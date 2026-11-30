import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.middleware';
import {
  getWorkflows,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
  getWorkflowLogs,
  testDispatch,
} from '../controllers/workflow.controller';

const router = Router();

router.use(authenticate, requireAdmin);

router.get('/', getWorkflows);
router.post('/', createWorkflow);
router.get('/logs', getWorkflowLogs);
router.post('/test-dispatch', testDispatch);
router.put('/:id', updateWorkflow);
router.delete('/:id', deleteWorkflow);

export default router;
