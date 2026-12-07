'use strict';

const express = require('express');
const router = express.Router();
const { requireAuth } = require('../../middleware/auth');
const { requireFeature } = require('../../middleware/entitlements');
const controller = require('./controller');

const webhooksFeature = requireFeature('webhooks');

router.get('/daily-reports', requireAuth, controller.list);
router.get('/daily-reports/:uid', requireAuth, controller.detail);
router.post(
    '/daily-reports/recover-date',
    requireAuth,
    webhooksFeature,
    controller.recoverDate
);
router.post(
    '/daily-reports/:uid/recover',
    requireAuth,
    webhooksFeature,
    controller.recover
);

module.exports = router;
