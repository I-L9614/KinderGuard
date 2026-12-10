import Supplier from '../models/Supplier.js';
import Branch from '../models/Branch.js';
import MiscPayment from '../models/MiscPayment.js';
import MiscAudit from '../models/MiscAudit.js';
import { getAdminId } from '../utils/access.js';
import { normName } from '../utils/normName.js';
import { calendarDay, israelToday } from '../utils/israelTime.js';
import { runFreeReport } from '../ai/freeReport.js';

// Miscellaneous payments (תשלומים שונים): one-off cheques and bank transfers
// to permanent suppliers, or to no supplier at all. No schedule, no series:
// each payment is entered by hand. Status flow mirrors rent: Pending (still
// owed), Handed (a cheque was given, not yet cleared - cheques only),
// Cleared (done). Reverts and cancellations are audited, never erased.

const dayStart = (value) => (value === undefined ? israelToday() : calendarDay(value));
const validDate = (value) => value && !Number.isNaN(new Date(value).getTime());

// ----- suppliers -----

export const listSuppliers = async (req, res) => {
  const suppliers = await Supplier.find({ adminId: getAdminId(req.user) }).sort({ name: 1 });
  res.json(suppliers);
};

export const createSupplier = async (req, res) => {
  const adminId = getAdminId(req.user);
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'יש להזין שם ספק' });
  const nameKey = normName(name);
  const existing = await Supplier.findOne({ adminId, nameKey });
  if (existing) return res.status(409).json({ message: 'כבר קיים ספק בשם הזה' });
  try {
    const supplier = await Supplier.create({ adminId, name, nameKey, notes: String(req.body.notes || '').trim() });
    res.status(201).json(supplier);
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ message: 'כבר קיים ספק בשם הזה' });
    throw error;
  }
};

export const updateSupplier = async (req, res) => {
  const adminId = getAdminId(req.user);
  const supplier = await Supplier.findOne({ _id: req.params.id, adminId });
  if (!supplier) return res.status(404).json({ message: 'הספק לא נמצא' });
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'יש להזין שם ספק' });
  const nameKey = normName(name);
  if (nameKey !== supplier.nameKey && await Supplier.exists({ adminId, nameKey, _id: { $ne: supplier._id } })) {
    return res.status(409).json({ message: 'כבר קיים ספק בשם הזה' });
  }
  supplier.name = name;
  supplier.nameKey = nameKey;
  supplier.notes = String(req.body.notes || '').trim();
  await supplier.save();
  // Keep the denormalized display name on payments in sync.
  await MiscPayment.updateMany({ supplierId: supplier._id, status: { $ne: 'Cancelled' } }, { $set: { supplierName: supplier.name } });
  res.json(supplier);
};

export const archiveSupplier = async (req, res) => {
  const supplier = await Supplier.findOne({ _id: req.params.id, adminId: getAdminId(req.user) });
  if (!supplier) return res.status(404).json({ message: 'הספק לא נמצא' });
  supplier.archived = true; supplier.archivedAt = new Date();
  await supplier.save();
  res.json(supplier);
};

export const restoreSupplier = async (req, res) => {
  const supplier = await Supplier.findOne({ _id: req.params.id, adminId: getAdminId(req.user) });
  if (!supplier) return res.status(404).json({ message: 'הספק לא נמצא' });
  supplier.archived = false; supplier.archivedAt = null;
  await supplier.save();
  res.json(supplier);
};

export const deleteSupplier = async (req, res) => {
  const adminId = getAdminId(req.user);
  const supplier = await Supplier.findOne({ _id: req.params.id, adminId });
  if (!supplier) return res.status(404).json({ message: 'הספק לא נמצא' });
  if (await MiscPayment.exists({ supplierId: supplier._id, status: { $ne: 'Cancelled' } })) {
    return res.status(409).json({ message: 'לספק יש תשלומים רשומים - לא ניתן למחוק אותו' });
  }
  await Supplier.deleteOne({ _id: supplier._id });
  res.json({ deleted: true });
};

// ----- payments -----

export const listPayments = async (req, res) => {
  const payments = await MiscPayment.find({ adminId: getAdminId(req.user), status: { $ne: 'Cancelled' } })
    .populate('supplierId', 'name archived')
    .populate('branchId', 'name')
    .sort({ dueDate: 1 });
  res.json(payments);
};

const loadSupplier = async (adminId, supplierId, res, keepId = null) => {
  if (!supplierId) return null;
  const supplier = await Supplier.findOne({ _id: supplierId, adminId });
  if (!supplier) { res.status(404).json({ message: 'הספק לא נמצא' }); return undefined; }
  if (supplier.archived && String(supplier._id) !== String(keepId || '')) { res.status(409).json({ message: 'הספק בארכיון. החזירו אותו מהארכיון כדי לרשום עליו תשלום חדש.' }); return undefined; }
  return supplier;
};

// Optional branch link: must be a branch of this account.
const loadBranch = async (adminId, branchId, res) => {
  if (!branchId) return null;
  if (!/^[a-f\d]{24}$/i.test(String(branchId))) { res.status(404).json({ message: 'הסניף לא נמצא' }); return undefined; }
  const branch = await Branch.findOne({ _id: branchId, adminId });
  if (!branch) { res.status(404).json({ message: 'הסניף לא נמצא' }); return undefined; }
  return branch;
};

export const createPayment = async (req, res) => {
  const adminId = getAdminId(req.user);
  const { method, description } = req.body;
  if (!['cheque', 'transfer'].includes(method)) return res.status(400).json({ message: 'אמצעי התשלום אינו תקין' });
  const amount = Number(req.body.amount);
  if (!(amount > 0)) return res.status(400).json({ message: 'יש להזין סכום חיובי' });
  if (!validDate(req.body.dueDate)) return res.status(400).json({ message: 'יש להזין מועד תשלום תקין' });
  const supplier = await loadSupplier(adminId, req.body.supplierId || null, res);
  if (supplier === undefined) return;
  const branch = await loadBranch(adminId, req.body.branchId || null, res);
  if (branch === undefined) return;
  const payment = await MiscPayment.create({
    adminId,
    supplierId: supplier?._id || null,
    supplierName: supplier?.name || '',
    branchId: branch?._id || null,
    branchName: branch?.name || '',
    method,
    amount,
    dueDate: dayStart(req.body.dueDate),
    description: String(description || '').trim(),
  });
  res.status(201).json(payment);
};

const findPayment = async (req, res) => {
  const payment = await MiscPayment.findOne({ _id: req.params.id, adminId: getAdminId(req.user) });
  if (!payment) { res.status(404).json({ message: 'התשלום לא נמצא' }); return null; }
  return payment;
};

// Manual correction of the record (amount, date, supplier, method, what it is
// for). The original values survive in the audit trail.
export const editPayment = async (req, res) => {
  const payment = await findPayment(req, res);
  if (!payment) return;
  if (payment.status === 'Cleared' || payment.status === 'Cancelled') {
    return res.status(409).json({ message: 'לא ניתן לערוך תשלום שנפרע או בוטל' });
  }
  const { method, description } = req.body;
  const amount = Number(req.body.amount);
  if (!(amount > 0)) return res.status(400).json({ message: 'יש להזין סכום חיובי' });
  if (!validDate(req.body.dueDate)) return res.status(400).json({ message: 'יש להזין מועד תשלום תקין' });
  if (!['cheque', 'transfer'].includes(method)) return res.status(400).json({ message: 'אמצעי התשלום אינו תקין' });
  const supplier = await loadSupplier(getAdminId(req.user), req.body.supplierId || null, res, payment.supplierId);
  if (supplier === undefined) return;
  const branch = await loadBranch(getAdminId(req.user), req.body.branchId || null, res);
  if (branch === undefined) return;
  const before = { amount: payment.amount, dueDate: payment.dueDate, method: payment.method, supplierName: payment.supplierName, branchName: payment.branchName, description: payment.description, status: payment.status };
  payment.amount = amount;
  payment.dueDate = dayStart(req.body.dueDate);
  payment.method = method;
  payment.supplierId = supplier?._id || null;
  payment.supplierName = supplier?.name || '';
  payment.branchId = branch?._id || null;
  payment.branchName = branch?.name || '';
  payment.description = String(description || '').trim();
  payment.lastEditedAt = new Date();
  await payment.save();
  await MiscAudit.create({
    adminId: payment.adminId,
    action: 'edit_payment',
    paymentId: payment._id,
    supplierName: payment.supplierName,
    reason: String(req.body.reason || '').trim(),
    before,
    after: { amount: payment.amount, dueDate: payment.dueDate, method: payment.method, supplierName: payment.supplierName, branchName: payment.branchName, description: payment.description, status: payment.status },
    createdBy: req.user._id,
  });
  res.json(payment);
};

export const markPaymentHanded = async (req, res) => {
  const payment = await findPayment(req, res);
  if (!payment) return;
  if (payment.method !== 'cheque') return res.status(400).json({ message: 'סימון ״צ\'ק נמסר״ רלוונטי רק לתשלום בצ\'ק. בהעברה בנקאית סמנו ישירות ״נפרע״.' });
  if (payment.status !== 'Pending') return res.status(409).json({ message: 'אפשר לסמן ״נמסר״ רק תשלום שממתין למסירה' });
  const updated = await MiscPayment.findOneAndUpdate(
    { _id: payment._id, status: 'Pending' },
    { $set: { status: 'Handed', paidAt: new Date() } },
    { new: true },
  );
  if (!updated) return res.status(409).json({ message: 'התשלום השתנה בינתיים. רעננו ונסו שוב.' });
  res.json(updated);
};

export const markPaymentCleared = async (req, res) => {
  const payment = await findPayment(req, res);
  if (!payment) return;
  if (!['Pending', 'Handed'].includes(payment.status)) return res.status(409).json({ message: 'התשלום כבר נפרע או בוטל' });
  const clearedAt = new Date();
  const updated = await MiscPayment.findOneAndUpdate(
    { _id: payment._id, status: { $in: ['Pending', 'Handed'] } },
    [{ $set: { status: 'Cleared', clearedAt, paidAt: { $ifNull: ['$paidAt', clearedAt] } } }],
    { new: true, updatePipeline: true },
  );
  if (!updated) return res.status(409).json({ message: 'התשלום השתנה בינתיים. רעננו ונסו שוב.' });
  res.json(updated);
};

// Reverting never touches a real bank account or cheque: a Cleared cheque
// with a recorded handover returns to Handed, everything else to Pending.
const revertState = (doc) => {
  if (doc.status === 'Cleared') return doc.method === 'cheque' && doc.paidAt ? 'Handed' : 'Pending';
  if (doc.status === 'Handed') return 'Pending';
  return null;
};

export const revertPaymentStatus = async (req, res) => {
  const payment = await findPayment(req, res);
  if (!payment) return;
  const target = revertState(payment);
  if (!target) return res.status(409).json({ message: 'אפשר לבטל סימון רק של תשלום שסומן כנמסר או כנפרע' });
  const before = { status: payment.status, paidAt: payment.paidAt, clearedAt: payment.clearedAt };
  const updated = await MiscPayment.findOneAndUpdate(
    { _id: payment._id, status: payment.status },
    { $set: { status: target, paidAt: target === 'Pending' ? null : payment.paidAt, clearedAt: null } },
    { new: true },
  );
  if (!updated) return res.status(409).json({ message: 'התשלום השתנה בינתיים. רעננו ונסו שוב.' });
  await MiscAudit.create({
    adminId: payment.adminId,
    action: 'revert_payment',
    paymentId: payment._id,
    supplierName: payment.supplierName,
    reason: String(req.body.reason || '').trim(),
    before,
    after: { status: updated.status, paidAt: updated.paidAt, clearedAt: updated.clearedAt },
    createdBy: req.user._id,
  });
  res.json(updated);
};

// Cancels the RECORD of a payment that was never actually made. The row is
// kept as Cancelled with an audit entry, never hard-deleted.
export const cancelPayment = async (req, res) => {
  const payment = await findPayment(req, res);
  if (!payment) return;
  if (payment.status === 'Cleared') return res.status(409).json({ message: 'לא ניתן לבטל תשלום שכבר נפרע - אפשר לבטל את הסימון' });
  if (payment.status === 'Cancelled') return res.status(409).json({ message: 'התשלום כבר בוטל' });
  const updated = await MiscPayment.findOneAndUpdate(
    { _id: payment._id, status: { $in: ['Pending', 'Handed'] } },
    { $set: { status: 'Cancelled' } },
    { new: true },
  );
  if (!updated) return res.status(409).json({ message: 'התשלום השתנה בינתיים. רעננו ונסו שוב.' });
  await MiscAudit.create({
    adminId: payment.adminId,
    action: 'cancel_payment',
    paymentId: payment._id,
    supplierName: payment.supplierName,
    reason: String(req.body.reason || '').trim(),
    before: { status: payment.status, amount: payment.amount, dueDate: payment.dueDate },
    after: { removed: true },
    createdBy: req.user._id,
  });
  res.json(updated);
};

// ----- reports -----
// Fixed-pattern reports (kind) plus a custom one, all built on the same validated report runner the AI
// assistant uses for free-form requests, so the screen, the assistant and the printout always agree.
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);
const FIXED_REPORTS = {
  open_by_supplier: (t) => ({ title: 'פתוח לתשלום לפי ספק', from: '2020-01-01', to: '2100-01-01', status: 'Open', groupBy: 'supplier', metric: 'sum' }),
  overdue: (t) => { const y = new Date(t); y.setUTCDate(y.getUTCDate() - 1); return { title: 'תשלומים שעבר מועדם ולא נפרעו', from: '2020-01-01', to: isoDay(y), status: 'Open', metric: 'list' }; },
  upcoming_30: (t) => { const e = new Date(t); e.setUTCDate(e.getUTCDate() + 30); return { title: 'תשלומים פתוחים ב־30 הימים הקרובים', from: isoDay(t), to: isoDay(e), status: 'Open', metric: 'list' }; },
  month_by_supplier: (t) => ({ title: 'תשלומי החודש לפי ספק', from: `${isoDay(t).slice(0, 7)}-01`, to: isoDay(new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0))), groupBy: 'supplier', metric: 'sum' }),
  year_by_month: (t) => ({ title: 'תשלומי השנה לפי חודש', from: `${t.getUTCFullYear()}-01-01`, to: `${t.getUTCFullYear()}-12-31`, groupBy: 'month', metric: 'sum' }),
  paid_by_supplier: (t) => ({ title: 'שולם בפועל השנה לפי ספק', from: `${t.getUTCFullYear()}-01-01`, to: `${t.getUTCFullYear()}-12-31`, status: 'Cleared', groupBy: 'supplier', metric: 'sum' }),
};
export const getReport = async (req, res) => {
  const q = req.query || {};
  const today = israelToday();
  let spec;
  if (q.kind && q.kind !== 'custom') {
    if (!FIXED_REPORTS[q.kind]) return res.status(400).json({ message: 'סוג הדוח אינו מוכר' });
    spec = { entity: 'misc_payments', ...FIXED_REPORTS[q.kind](today) };
  } else {
    const ok = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    const from = ok(q.from) ? q.from : '2020-01-01';
    const to = ok(q.to) ? q.to : '2100-01-01';
    if (from > to) return res.status(400).json({ message: 'תאריך ההתחלה מאוחר מתאריך הסיום' });
    if (q.status && !['Pending', 'Handed', 'Cleared', 'Open'].includes(q.status)) return res.status(400).json({ message: 'סטטוס לא תקין' });
    if (q.method && !['cheque', 'transfer'].includes(q.method)) return res.status(400).json({ message: 'אמצעי תשלום לא תקין' });
    if (q.groupBy && !['supplier', 'month', 'status', 'method', 'branch'].includes(q.groupBy)) return res.status(400).json({ message: 'קיבוץ לא תקין' });
    spec = { entity: 'misc_payments', title: 'תשלומים שונים - דוח מותאם', from, to, ...(q.status ? { status: q.status } : {}), ...(q.method ? { method: q.method } : {}), ...(q.supplier ? { supplier: String(q.supplier).slice(0, 100) } : {}), ...(q.branch ? { branch: String(q.branch).slice(0, 100) } : {}), ...(q.groupBy ? { groupBy: q.groupBy } : {}), metric: q.groupBy ? 'sum' : 'list' };
  }
  const out = await runFreeReport(req.user, spec, { runReport: null });
  res.json({ title: out.title, filters: out.filters || [], note: out.note || '', summary: out.summary || null, rows: out.rows || [], groupBy: spec.groupBy || null });
};
