const router = require('express').Router();
const {
  getSenders,
  getPlatformSenders,
  getPricing,
  getSender,
  getSenderFeeInvoice,
  addSender,
  setDefault,
  deleteSender,
} = require('../../controllers/client/senderController');
const auth = require('../../middleware/common/auth');
const tenantIsolation = require('../../middleware/common/tenantIsolation');
const { checkPlanLimit } = require('../../middleware/client/subscriptionCheck');
const { requireActiveSubscription } = require('../../middleware/client/requireActiveSubscription');

router.get('/platform', getPlatformSenders);
router.get('/pricing', getPricing);

router.get('/', auth, tenantIsolation, getSenders);
router.post('/', auth, tenantIsolation, requireActiveSubscription, checkPlanLimit('senders'), addSender);

router.get('/:id/fee-invoice', auth, tenantIsolation, getSenderFeeInvoice);
router.get('/:id', auth, tenantIsolation, getSender);

router.put('/:id/default', auth, tenantIsolation, requireActiveSubscription, setDefault);
router.delete('/:id', auth, tenantIsolation, requireActiveSubscription, deleteSender);

module.exports = router;