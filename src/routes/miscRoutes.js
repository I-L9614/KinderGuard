import express from 'express';
import { protect, authorizeRoles } from '../middleware/authMiddleware.js';
import {
  listSuppliers, createSupplier, updateSupplier, deleteSupplier, archiveSupplier, restoreSupplier,
  listPayments, createPayment, editPayment,
  markPaymentHanded, markPaymentCleared, revertPaymentStatus, cancelPayment, getReport,
} from '../controllers/miscController.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = express.Router();
// Financial data is admin-only (managers of the account), exactly like rent.
router.use(asyncHandler(protect), authorizeRoles('Admin'));

router.get('/suppliers', asyncHandler(listSuppliers));
router.post('/suppliers', asyncHandler(createSupplier));
router.patch('/suppliers/:id', asyncHandler(updateSupplier));
router.post('/suppliers/:id/archive', asyncHandler(archiveSupplier));
router.post('/suppliers/:id/restore', asyncHandler(restoreSupplier));
router.delete('/suppliers/:id', asyncHandler(deleteSupplier));

router.get('/report', asyncHandler(getReport));
router.get('/payments', asyncHandler(listPayments));
router.post('/payments', asyncHandler(createPayment));
router.patch('/payments/:id', asyncHandler(editPayment));
router.post('/payments/:id/handed', asyncHandler(markPaymentHanded));
router.post('/payments/:id/cleared', asyncHandler(markPaymentCleared));
router.post('/payments/:id/revert', asyncHandler(revertPaymentStatus));
router.post('/payments/:id/cancel', asyncHandler(cancelPayment));

export default router;
