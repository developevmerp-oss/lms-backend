import { Response } from 'express';
import db from '../models';
import { AuthRequest } from '../middleware/auth.middleware';
import { dispatchWorkflowEvent } from '../services/workflowEngine.service';

/**
 * GET /api/admin/workflows
 * Lists all configured workflows
 */
export const getWorkflows = async (_req: AuthRequest, res: Response): Promise<any> => {
  try {
    const workflows = await db.AutomationWorkflow.findAll({
      order: [['createdAt', 'DESC']],
    });
    return res.status(200).json({ success: true, data: workflows });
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
    const { name, description, triggerType, triggerConditions, actions, status } = req.body;

    if (!name || !triggerType || !actions || !Array.isArray(actions)) {
      return res.status(400).json({
        success: false,
        message: 'Name, triggerType, and actions array are required.',
      });
    }

    const workflow = await db.AutomationWorkflow.create({
      name: name.trim(),
      description: description || null,
      triggerType,
      triggerConditions: triggerConditions || null,
      actions,
      status: status || 'active',
      createdBy: req.user!.id,
    });

    return res.status(201).json({
      success: true,
      message: 'Workflow created successfully.',
      data: workflow,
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

    const { name, description, triggerType, triggerConditions, actions, status } = req.body;

    await workflow.update({
      name: name ? name.trim() : workflow.name,
      description: description !== undefined ? description : workflow.description,
      triggerType: triggerType || workflow.triggerType,
      triggerConditions: triggerConditions !== undefined ? triggerConditions : workflow.triggerConditions,
      actions: actions || workflow.actions,
      status: status || workflow.status,
    });

    return res.status(200).json({
      success: true,
      message: 'Workflow updated successfully.',
      data: workflow,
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
    return res.status(200).json({ success: true, data: logs });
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
