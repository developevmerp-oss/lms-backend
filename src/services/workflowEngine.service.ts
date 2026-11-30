import db from '../models';
import { sendWhatsAppNotification, normalizePhoneNumber } from './whatsAppOutbound.service';
import { logCrmActivity } from './crm.service';

export interface WorkflowTriggerEvent {
  eventType: 'NEW_LEAD' | 'PAYMENT_COMPLETED' | 'INSTALLMENT_DUE' | 'WEBINAR_REGISTRATION' | 'STUDENT_SIGNUP';
  payload: {
    leadId?: string;
    userId?: string;
    studentName?: string;
    studentEmail?: string;
    studentPhone?: string;
    courseName?: string;
    tierName?: string;
    amount?: number;
    paymentId?: string;
    installmentIndex?: number;
    dueDate?: string;
    webinarTitle?: string;
    webinarDate?: string;
    metadata?: any;
  };
}

/**
 * Dispatches an event through all matching and active AutomationWorkflows
 */
export async function dispatchWorkflowEvent(event: WorkflowTriggerEvent): Promise<void> {
  try {
    const activeWorkflows = await db.AutomationWorkflow.findAll({
      where: {
        triggerType: event.eventType,
        status: 'active',
      },
    });

    if (!activeWorkflows || activeWorkflows.length === 0) {
      return;
    }

    for (const wf of activeWorkflows) {
      executeWorkflowAsync(wf, event).catch((err) => {
        console.error(`[WorkflowEngine] Error executing workflow ${wf.id} (${wf.name}):`, err?.message);
      });
    }
  } catch (err: any) {
    console.error('[WorkflowEngine] dispatchWorkflowEvent failed:', err?.message);
  }
}

async function executeWorkflowAsync(workflow: any, event: WorkflowTriggerEvent): Promise<void> {
  const log = await db.WorkflowExecutionLog.create({
    workflowId: workflow.id,
    triggerEvent: event.eventType,
    status: 'running',
    contextPayload: event.payload,
    startedAt: new Date(),
  });

  try {
    const actions = workflow.actions || [];
    const results: any[] = [];

    for (const action of actions) {
      switch (action.type) {
        case 'SEND_WHATSAPP': {
          const recipientPhone = event.payload.studentPhone;
          if (recipientPhone) {
            const templateName = action.templateName || 'welcome_general';
            const params = action.params || [];
            const sendRes = await sendWhatsAppNotification({
              phoneNumber: recipientPhone,
              templateName,
              parameters: params.map((p: string) => event.payload[p as keyof typeof event.payload] || p),
            });
            results.push({ action: 'SEND_WHATSAPP', phone: normalizePhoneNumber(recipientPhone), result: sendRes });
          } else {
            results.push({ action: 'SEND_WHATSAPP', skipped: true, reason: 'No phone number provided in event payload' });
          }
          break;
        }

        case 'ASSIGN_LEAD': {
          if (event.payload.leadId && action.assignedAdminId) {
            const lead = await db.CrmLead.findByPk(event.payload.leadId);
            if (lead) {
              const admin = await db.User.findByPk(action.assignedAdminId);
              await lead.update({
                assignedAdminId: action.assignedAdminId,
                assignedAdminName: admin ? admin.name : 'Assigned Staff',
              });
              await logCrmActivity(
                lead.id,
                'lead_assigned',
                `Workflow "${workflow.name}" auto-assigned lead to ${admin ? admin.name : 'Staff'}`,
                null
              );
              results.push({ action: 'ASSIGN_LEAD', leadId: lead.id, assignedTo: admin?.name });
            }
          }
          break;
        }

        case 'LOG_CRM_NOTE': {
          if (event.payload.leadId) {
            await logCrmActivity(
              event.payload.leadId,
              'notes_added',
              action.noteTitle || 'Automated Workflow Action',
              action.noteBody || `Triggered by workflow: ${workflow.name}`,
              null
            );
            results.push({ action: 'LOG_CRM_NOTE', success: true });
          }
          break;
        }

        default:
          results.push({ action: action.type, warning: 'Unrecognized action type' });
      }
    }

    await log.update({
      status: 'completed',
      actionsExecuted: results,
      completedAt: new Date(),
    });

    // Update workflow last run
    await workflow.update({
      lastRunAt: new Date(),
      executionCount: (workflow.executionCount || 0) + 1,
    });
  } catch (execErr: any) {
    await log.update({
      status: 'failed',
      errorMessage: execErr?.message,
      completedAt: new Date(),
    });
  }
}
