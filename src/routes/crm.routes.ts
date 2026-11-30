import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import {
  getCrmStats,
  getLeads,
  getLeadById,
  createLead,
  updateLead,
  updateLeadStage,
  addLeadActivity,
  scheduleFollowUp,
  completeFollowUp,
  convertLeadToStudent,
  getPendingFollowUps,
  triggerWebinarSync,
  exportLeadsCsv,
  importLeadsBatch,
} from '../controllers/crm.controller';

const router = Router();

// Protect ALL CRM endpoints: only authenticated administrators can access
router.use(authenticate, requireAdmin);

// Dashboard Metrics
router.get('/stats', getCrmStats);

// Follow-ups Alerts (Today & Overdue)
router.get('/followups/pending', getPendingFollowUps);

// Lead Directory & Operations
router.get('/export', exportLeadsCsv);
router.post('/import', importLeadsBatch);
router.get('/leads', getLeads);
router.post('/leads', createLead);
router.get('/leads/:id', getLeadById);
router.put('/leads/:id', updateLead);

// Stage Transition (Kanban & Selector)
router.put('/leads/:id/stage', updateLeadStage);

// Activity Log & Timeline
router.post('/leads/:id/activities', addLeadActivity);

// Follow-up Scheduling & Completion
router.post('/leads/:id/followups', scheduleFollowUp);
router.put('/followups/:followUpId/complete', completeFollowUp);

// Student & Payment Conversion
router.post('/leads/:id/convert', convertLeadToStudent);

// Synchronization Trigger
router.post('/sync-webinars', triggerWebinarSync);

export default router;
