import db from '../models';
import { sendWhatsAppNotification, normalizePhoneNumber } from './whatsAppOutbound.service';
import { logCrmActivity, normalizeEmail, normalizePhone } from './crm.service';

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
        isActive: true,
      },
    });

    if (!activeWorkflows || activeWorkflows.length === 0) {
      return;
    }

    await Promise.all(
      activeWorkflows.map((wf: any) =>
        executeWorkflowAsync(wf, event).catch((err) => {
          console.error(`[WorkflowEngine] Error executing workflow ${wf.id} (${wf.name}):`, err?.message);
        })
      )
    );
  } catch (err: any) {
    console.error('[WorkflowEngine] dispatchWorkflowEvent failed:', err?.message);
  }
}

const TRIGGER_ENV_TEMPLATE_MAP: Record<string, string> = {
  NEW_LEAD: 'WA_TEMPLATE_LEAD_WELCOME',
  STUDENT_SIGNUP: 'WA_TEMPLATE_STUDENT_WELCOME',
  WEBINAR_REGISTRATION: 'WA_TEMPLATE_WEBINAR_CONFIRMED',
  PAYMENT_COMPLETED: 'WA_TEMPLATE_PAYMENT_CONFIRMED',
  INSTALLMENT_DUE: 'WA_TEMPLATE_INSTALLMENT_REMINDER',
};

const TRIGGER_DEFAULT_PARAMS: Record<WorkflowTriggerEvent['eventType'], string[]> = {
  NEW_LEAD: ['studentName', 'courseName'],
  STUDENT_SIGNUP: ['studentName'],
  WEBINAR_REGISTRATION: ['studentName', 'webinarTitle', 'webinarDate'],
  PAYMENT_COMPLETED: ['studentName', 'amount', 'tierName'],
  INSTALLMENT_DUE: ['studentName', 'installmentIndex', 'amount', 'tierName', 'dueDate'],
};

const PAYLOAD_FIELD_FALLBACKS: Record<string, string> = {
  studentName: 'Art Student',
  courseName: 'Resin Art Masterclass',
  tierName: 'Academy Program',
  webinarTitle: 'Live Masterclass',
  webinarDate: 'Upcoming Session',
  amount: '0',
  installmentIndex: '1',
  dueDate: 'Upcoming Due Date',
};

function resolveWorkflowParamKeys(eventType: WorkflowTriggerEvent['eventType'], rawActionParams: unknown): string[] {
  const defaults = TRIGGER_DEFAULT_PARAMS[eventType] || ['studentName'];
  const list = Array.isArray(rawActionParams) ? rawActionParams.map(String).filter(Boolean) : [];
  if (list.length === 0) return defaults;
  // Repair legacy workflows created when admin UI hardcoded ["studentName", "courseName"] for all triggers
  const isLegacyStaticDefault = list.length === 2 && list[0] === 'studentName' && list[1] === 'courseName';
  if (isLegacyStaticDefault && eventType !== 'NEW_LEAD') {
    return defaults;
  }
  return list;
}

async function resolveMatchingCrmLead(payload: WorkflowTriggerEvent['payload']): Promise<any | null> {
  try {
    if (payload.leadId) {
      const byPk = await db.CrmLead.findByPk(payload.leadId);
      if (byPk) return byPk;
    }
    if (payload.userId) {
      const byStudent = await db.CrmLead.findOne({ where: { convertedStudentId: payload.userId } });
      if (byStudent) return byStudent;
    }
    const normEmail = normalizeEmail(payload.studentEmail);
    if (normEmail) {
      const byEmail = await db.CrmLead.findOne({ where: { normalizedEmail: normEmail } });
      if (byEmail) return byEmail;
    }
    const normPhone = normalizePhone(payload.studentPhone);
    if (normPhone) {
      const byPhone = await db.CrmLead.findOne({ where: { normalizedPhone: normPhone } });
      if (byPhone) return byPhone;
    }
    return null;
  } catch {
    return null;
  }
}

async function executeWorkflowAsync(workflow: any, event: WorkflowTriggerEvent): Promise<void> {
  const triggerEntityId = event.payload.leadId || event.payload.userId || event.payload.paymentId || null;

  try {
    const actions = workflow.actions || [];
    const results: any[] = [];
    let cachedLead: any | undefined;
    const getLead = async () => {
      if (cachedLead === undefined) {
        cachedLead = await resolveMatchingCrmLead(event.payload);
      }
      return cachedLead;
    };

    for (const action of actions) {
      switch (action.type) {
        case 'SEND_WHATSAPP': {
          const recipientPhone = event.payload.studentPhone;
          if (recipientPhone) {
            const envOverrideKey = TRIGGER_ENV_TEMPLATE_MAP[event.eventType];
            const envTemplateName = envOverrideKey ? String(process.env[envOverrideKey] || '').trim() : '';
            const configuredActionTemplate = (action.templateName || 'hello_world').trim();
            const templateName =
              configuredActionTemplate === 'hello_world' && envTemplateName
                ? envTemplateName
                : configuredActionTemplate;

            const isDefaultHelloWorld = templateName === 'hello_world';
            const metaInfo = (event.payload.metadata || {}) as Record<string, any>;
            if (
              metaInfo.directWhatsAppSent &&
              metaInfo.directTemplateName &&
              templateName === String(metaInfo.directTemplateName).trim()
            ) {
              results.push({
                action: 'SEND_WHATSAPP',
                skipped: true,
                templateName,
                reason: 'Already dispatched by primary lifecycle notification (deduplicated)',
              });
              break;
            }
            const paramKeys = resolveWorkflowParamKeys(event.eventType, action.params);
            const resolvedParams = paramKeys
              .map((key: string) => {
                const rawVal = event.payload[key as keyof typeof event.payload];
                if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '') {
                  return String(rawVal).trim();
                }
                return PAYLOAD_FIELD_FALLBACKS[key] ?? key;
              })
              .filter(Boolean);

            const sendRes = await sendWhatsAppNotification({
              leadId: event.payload.leadId,
              userId: event.payload.userId,
              phoneNumber: recipientPhone,
              templateName,
              text: templateName === 'custom_text' ? action.text || `Hello ${event.payload.studentName || 'there'}!` : undefined,
              parameters:
                isDefaultHelloWorld || templateName === 'custom_text' || resolvedParams.length === 0
                  ? {}
                  : {
                      components: [
                        {
                          type: 'body',
                          parameters: resolvedParams.map((val: string) => ({ type: 'text', text: val })),
                        },
                      ],
                    },
            });
            results.push({ action: 'SEND_WHATSAPP', templateName, phone: normalizePhoneNumber(recipientPhone), result: sendRes });
          } else {
            results.push({ action: 'SEND_WHATSAPP', skipped: true, reason: 'No phone number provided in event payload' });
          }
          break;
        }

        case 'ASSIGN_LEAD': {
          const lead = await getLead();
          if (lead && action.assignedAdminId) {
            const admin = await db.User.findByPk(action.assignedAdminId);
            await lead.update({
              assignedAdminId: action.assignedAdminId,
              assignedAdminName: admin ? admin.name : 'Assigned Staff',
            });
            await logCrmActivity(
              lead.id,
              'lead_assigned',
              'Workflow Auto-Assignment',
              `Workflow "${workflow.name}" auto-assigned lead to ${admin ? admin.name : 'Staff'}`,
              null
            );
            results.push({ action: 'ASSIGN_LEAD', leadId: lead.id, assignedTo: admin?.name });
          } else {
            results.push({ action: 'ASSIGN_LEAD', skipped: true, reason: 'No matching CRM lead or assignedAdminId' });
          }
          break;
        }

        case 'LOG_CRM_NOTE': {
          const lead = await getLead();
          if (lead) {
            await logCrmActivity(
              lead.id,
              'notes_added',
              action.noteTitle || 'Automated Workflow Action',
              action.noteBody || `Triggered by workflow: ${workflow.name}`,
              null
            );
            results.push({ action: 'LOG_CRM_NOTE', leadId: lead.id, success: true });
          } else {
            results.push({ action: 'LOG_CRM_NOTE', skipped: true, reason: 'No matching CRM lead found' });
          }
          break;
        }

        default:
          results.push({ action: action.type, warning: 'Unrecognized action type' });
      }
    }

    await db.WorkflowExecutionLog.create({
      workflowId: workflow.id,
      triggerEntityId,
      status: 'SUCCESS',
      executionLog: {
        eventType: event.eventType,
        payload: event.payload,
        results,
      },
      executedAt: new Date(),
    });

    await workflow.update({
      lastExecutedAt: new Date(),
      executionCount: (workflow.executionCount || 0) + 1,
    });
  } catch (execErr: any) {
    await db.WorkflowExecutionLog.create({
      workflowId: workflow.id,
      triggerEntityId,
      status: 'FAILED',
      executionLog: {
        eventType: event.eventType,
        payload: event.payload,
      },
      errorMessage: execErr?.message || 'Workflow execution failed',
      executedAt: new Date(),
    });
  }
}
