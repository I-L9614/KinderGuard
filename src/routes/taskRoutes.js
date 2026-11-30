import express from 'express';
import { body, param, query } from 'express-validator';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import { listTasks, createTask, updateTask, deleteTask, markTasksViewed } from '../controllers/taskController.js';
import { listAssignableUsers } from '../controllers/userController.js';
import { handleValidation } from '../middleware/validationMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = express.Router();
const statuses = ['To_Do', 'In_Progress', 'Done'];

router.get('/', asyncHandler(protect), [query('scope').optional().isIn(['all']), query('status').optional().isIn(statuses), handleValidation], asyncHandler(listTasks));
router.post('/', asyncHandler(protect), [
  body('title').isString().trim().isLength({ min: 1, max: 200 }),
  body('notes').optional().isString().isLength({ max: 2000 }),
  body('dueDate').optional({ nullable: true }).isISO8601(),
  body('dueTime').optional({ nullable: true }).custom((v) => v === '' || v === null || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)).withMessage('שעת יעד לא תקינה'),
  body('branchId').optional({ nullable: true }).isMongoId(),
  body('assignees').optional().isArray().withMessage('רשימת נמענים לא תקינה'),
  body('assignees.*').optional().isMongoId().withMessage('נמען לא תקין'),
  body('assignAll').optional().isBoolean().withMessage('assignAll חייב להיות בוליאני'),
  handleValidation,
], asyncHandler(createTask));
router.post('/viewed', asyncHandler(protect), asyncHandler(markTasksViewed));
router.get('/assignable-users', asyncHandler(protect), authorizeRoles('Admin'), asyncHandler(listAssignableUsers));
router.patch('/:id', asyncHandler(protect), [
  param('id').isMongoId(),
  body('title').optional().isString().trim().isLength({ min: 1, max: 200 }),
  body('notes').optional().isString().isLength({ max: 2000 }),
  body('status').optional().isIn(statuses),
  body('dueDate').optional({ nullable: true }).isISO8601(),
  body('dueTime').optional({ nullable: true }).custom((v) => v === '' || v === null || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)).withMessage('שעת יעד לא תקינה'),
  body('branchId').optional({ nullable: true }).isMongoId(),
  handleValidation,
], asyncHandler(updateTask));
router.delete('/:id', asyncHandler(protect), [param('id').isMongoId(), handleValidation], asyncHandler(deleteTask));

export default router;
