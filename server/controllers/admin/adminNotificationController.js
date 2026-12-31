const User = require('../../models/client/User');
const Organization = require('../../models/client/Organization');
const EmailLog = require('../../models/client/EmailLog');
const SystemSetting = require('../../models/admin/SystemSetting');
const emailService = require('../../services/emailService');
const { AppError } = require('../../middleware/common/errorHandler');
const logger = require('../../utils/logger');

const getEmailStats = async (req, res, next) => {
  try {
    const accounts = [
      process.env.BREVO_API_KEY,
      process.env.BREVO_API_KEY_2,
      process.env.BREVO_API_KEY_3,
    ].reduce((configured, key) => {
      if (key) configured.push(key);
      return configured;
    }, []);
    const activeAccountSetting = await SystemSetting.findOne({ key: 'brevo_active_account_id' }).lean();
    const activeAccountId = activeAccountSetting?.value || (accounts.length ? 'account-1' : null);

    const accountDetails = accounts.map((key, i) => ({
      id: 'account-' + (i + 1),
      account: 'Account ' + (i + 1),
      keyPrefix: key.substring(0, 10) + '...',
      isPrimary: 'account-' + (i + 1) === activeAccountId,
    }));

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const thisMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);

    const [todayCount, monthCount, totalUsers] = await Promise.all([
      EmailLog.countDocuments({
        createdAt: { $gte: today },
        status: { $in: ['sent', 'delivered', 'opened', 'clicked'] },
      }),
      EmailLog.countDocuments({
        createdAt: { $gte: thisMonth },
        status: { $in: ['sent', 'delivered', 'opened', 'clicked'] },
      }),
      User.countDocuments({ isActive: true, isEmailVerified: true }),
    ]);

    const dailyLimit = accounts.length * 300;
    const usagePercent = dailyLimit > 0 ? Math.round((todayCount / dailyLimit) * 100) : 0;

    res.status(200).json({
      success: true,
      stats: {
        accounts: accountDetails,
        activeAccountId,
        accountsCount: accounts.length,
        dailyLimit,
        sentToday: todayCount,
        sentThisMonth: monthCount,
        remaining: Math.max(0, dailyLimit - todayCount),
        usagePercent,
        totalReachableUsers: totalUsers,
      },
    });
  } catch (error) { next(error); }
};

const setActiveEmailAccount = async (req, res, next) => {
  try {
    const { accountId } = req.body;
    const configuredAccounts = [
      process.env.BREVO_API_KEY,
      process.env.BREVO_API_KEY_2,
      process.env.BREVO_API_KEY_3,
    ].filter(Boolean);
    const isConfigured = /^account-[1-3]$/.test(accountId || '') &&
      Number(accountId.slice('account-'.length)) <= configuredAccounts.length;

    if (!isConfigured) {
      return next(new AppError('Select a configured email account', 400, 'VALIDATION_001'));
    }

    await SystemSetting.findOneAndUpdate(
      { key: 'brevo_active_account_id' },
      {
        $set: {
          value: accountId,
          type: 'string',
          description: 'Primary email sending account',
          group: 'notifications',
          isPublic: false,
          isEditable: true,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    logger.info('Admin selected primary email account: ' + accountId);
    res.status(200).json({ success: true, activeAccountId: accountId });
  } catch (error) { next(error); }
};

const getOrgActivity = async (req, res, next) => {
  try {
    const limit = parseInt(req.query.limit) || 4;

    const organizations = await Organization.find()
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const orgsWithUsers = await Promise.all(organizations.map(async (org) => {
      const userCount = await User.countDocuments({ organizationId: org._id });
      const owner = await User.findOne({ organizationId: org._id, role: 'owner' })
        .select('firstName lastName email createdAt')
        .lean();
      return {
        _id: org._id,
        name: org.name,
        email: org.email,
        createdAt: org.createdAt,
        userCount,
        owner: owner ? {
          name: owner.firstName + ' ' + owner.lastName,
          email: owner.email,
          joined: owner.createdAt,
        } : null,
      };
    }));

    res.status(200).json({ success: true, organizations: orgsWithUsers });
  } catch (error) { next(error); }
};

const sendToUser = async (req, res, next) => {
  try {
    const { userId, subject, message, fromName } = req.body;

    if (!userId || !subject || !message) {
      return next(new AppError('userId, subject, and message are required', 400, 'VALIDATION_001'));
    }

    const user = await User.findById(userId).select('email firstName lastName organizationId');
    if (!user) return next(new AppError('User not found', 404, 'NOT_FOUND'));

    await emailService.send(user.email, 'broadcastToUser', {
      firstName: user.firstName,
      subject,
      messageHtml: message,
    }, {
      priority: 'high',
      source: 'broadcast',
      organizationId: user.organizationId,
      userId: user._id,
      fromName: fromName || 'HDM BRIDGE Admin',
    });

    logger.info('Admin sent message to: ' + user.email);
    res.status(200).json({ success: true, message: 'Message sent to ' + user.email });
  } catch (error) { next(error); }
};

const sendToAllUsers = async (req, res, next) => {
  try {
    const { subject, message, fromName } = req.body;

    if (!subject || !message) {
      return next(new AppError('subject and message are required', 400, 'VALIDATION_001'));
    }

    const users = await User.find({ isActive: true, isEmailVerified: true })
      .select('email firstName lastName organizationId');

    if (users.length === 0) {
      return next(new AppError('No active verified users found', 404, 'NOT_FOUND'));
    }

    let queued = 0;
    const errors = [];

    for (const user of users) {
      try {
        await emailService.send(user.email, 'broadcastToAll', {
          firstName: user.firstName,
          subject,
          messageHtml: message,
        }, {
          priority: 'normal',
          source: 'broadcast',
          organizationId: user.organizationId,
          userId: user._id,
          fromName: fromName || 'HDM BRIDGE Admin',
        });
        queued++;
      } catch (err) {
        errors.push({ email: user.email, error: err.message });
      }
    }

    logger.info('Admin broadcast queued for ' + queued + ' users');

    res.status(200).json({
      success: true,
      message: 'Message queued for ' + queued + ' users',
      queued,
      failed: errors.length,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) { next(error); }
};

module.exports = { getEmailStats, setActiveEmailAccount, getOrgActivity, sendToUser, sendToAllUsers };