import express from 'express';
import { body } from 'express-validator';
import { protect } from '../middleware/authMiddleware.js';
import { getPushKey, subscribePush, unsubscribePush, testPush } from '../controllers/pushController.js';
import { handleValidation } from '../middleware/validationMiddleware.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

const router = express.Router();
router.get('/key', asyncHandler(getPushKey));
router.post('/subscriptions', asyncHandler(protect), [body('endpoint').isString(), body('keys.p256dh').isString(), body('keys.auth').isString(), handleValidation], asyncHandler(subscribePush));
router.delete('/subscriptions', asyncHandler(protect), [body('endpoint').isString(), handleValidation], asyncHandler(unsubscribePush));
router.post('/test', asyncHandler(protect), asyncHandler(testPush));
export default router;
