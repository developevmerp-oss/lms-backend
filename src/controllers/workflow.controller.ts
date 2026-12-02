import { Response } from 'express';
import db from '../models';
import { AuthRequest } from '../middleware/auth.middleware';
import { dispatchWorkflowEvent } from '../services/workflowEngine.service';

function serializeWorkflow(wf: any) {
  const plain = wf?.toJSON ? wf.toJSON() : wf;
  return {
    ...plain,
    status: plain.isActive === false ? 'inactive' : 'active',
    lastRunAt: plain.lastExecutedAt || null,
  };
}

function serializeWorkflowLog(log: any) {
  const plain = log?.toJSON ? log.toJSON() : log;
  const execLog = plain.executionLog || {};
  const mappedStatus =
    plain.status === 'SUCCESS' ? 'completed' : plain.status === 'FAILED' ? 'failed' : String(plain.status || '').toLowerCase();
  return {
    ...plain,
    status: mappedStatus,
    rawStatus: plain.status,
    triggerEvent: execLog.eventType || plain.workflow?.triggerType || 'WORKFLOW_EVENT',
    contextPayload: execLog.payload || {},
    actionsExecuted: execLog.results || [],
    startedAt: plain.executedAt || plain.createdAt,
  };
}

/**
 * GET /api/admin/workflows
 * Lists all configured workflows
 */
export const getWorkflows = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const workflows = await db.AutomationWorkflow.findAll({
      order: [['createdAt', 'DESC']],
    });
    return res.status(200).json({ success: true, data: workflows.map(serializeWorkflow) });
  } catch (error: any) {
    console.error('[Get Workflows Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/admin/workflows
 * Creates a new automation workflow
 */
export const createWorkflow = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { name, triggerType, triggerConditions, conditions, actions, status, isActive } = req.body;

    if (!name || !triggerType || !actions || !Array.isArray(actions)) {
      return res.status(400).json({
        success: false,
        message: 'Name, triggerType, and actions array are required.',
      });
    }

    const resolvedActive = typeof isActive === 'boolean' ? isActive : status !== 'inactive';
    const resolvedConditions = Array.isArray(conditions)
      ? conditions
      : Array.isArray(triggerConditions)
      ? triggerConditions
      : [];

    const workflow = await db.AutomationWorkflow.create({
      name: name.trim(),
      triggerType,
      conditions: resolvedConditions,
      actions,
      isActive: resolvedActive,
    });

    return res.status(201).json({
      success: true,
      message: 'Workflow created successfully.',
      data: serializeWorkflow(workflow),
    });
  } catch (error: any) {
    console.error('[Create Workflow Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * PUT /api/admin/workflows/:id
 * Updates an automation workflow
 */
export const updateWorkflow = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const workflow = await db.AutomationWorkflow.findByPk(id);

    if (!workflow) {
      return res.status(404).json({ success: false, message: 'Workflow not found.' });
    }

    const { name, triggerType, triggerConditions, conditions, actions, status, isActive } = req.body;
    const resolvedActive =
      typeof isActive === 'boolean'
        ? isActive
        : status !== undefined
        ? status !== 'inactive'
        : workflow.isActive;

    await workflow.update({
      name: name ? name.trim() : workflow.name,
      triggerType: triggerType || workflow.triggerType,
      conditions: conditions !== undefined ? conditions : triggerConditions !== undefined ? triggerConditions : workflow.conditions,
      actions: actions || workflow.actions,
      isActive: resolvedActive,
    });

    return res.status(200).json({
      success: true,
      message: 'Workflow updated successfully.',
      data: serializeWorkflow(workflow),
    });
  } catch (error: any) {
    console.error('[Update Workflow Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * DELETE /api/admin/workflows/:id
 * Deactivates or removes a workflow
 */
export const deleteWorkflow = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const workflow = await db.AutomationWorkflow.findByPk(id);

    if (!workflow) {
      return res.status(404).json({ success: false, message: 'Workflow not found.' });
    }

    await workflow.destroy();
    return res.status(200).json({ success: true, message: 'Workflow removed successfully.' });
  } catch (error: any) {
    console.error('[Delete Workflow Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/admin/workflows/logs
 * Fetches recent execution history
 */
export const getWorkflowLogs = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const logs = await db.WorkflowExecutionLog.findAll({
      limit: 100,
      order: [['executedAt', 'DESC']],
      include: [{ model: db.AutomationWorkflow, as: 'workflow', attributes: ['id', 'name', 'triggerType'] }],
    });
    return res.status(200).json({ success: true, data: logs.map(serializeWorkflowLog) });
  } catch (error: any) {
    console.error('[Get Workflow Logs Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/admin/workflows/test-dispatch
 * Manually trigger a workflow test
 */
export const testDispatch = async (req: AuthRequest, res: Response): Promise<any> => {
  try {
    const { eventType, payload } = req.body;
    await dispatchWorkflowEvent({ eventType, payload });
    return res.status(200).json({ success: true, message: 'Test event dispatched successfully.' });
  } catch (error: any) {
    console.error('[Test Dispatch Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
