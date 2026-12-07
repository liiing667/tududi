'use strict';

const dailyReportService = require('./dailyReportService');
const { getAuthenticatedUserId } = require('../../utils/request-utils');
const { UnauthorizedError } = require('../../shared/errors');

function requireUserId(req) {
    const userId = getAuthenticatedUserId(req);
    if (!userId) throw new UnauthorizedError('Authentication required');
    return userId;
}

const handle = (fn) => async (req, res, next) => {
    try {
        res.json(await fn(requireUserId(req), req));
    } catch (error) {
        next(error);
    }
};

const controller = {
    list: handle((userId, req) =>
        dailyReportService.listTimeline(userId, { days: req.query.days })
    ),
    detail: handle((userId, req) =>
        dailyReportService.getReportDetail(userId, req.params.uid)
    ),
    recover: handle((userId, req) =>
        dailyReportService.recoverReport(userId, req.params.uid, {
            webhookUids: req.body?.webhook_uids,
        })
    ),
    recoverDate: handle((userId, req) =>
        dailyReportService.recoverDate(userId, req.body?.date, {
            webhookUids: req.body?.webhook_uids,
        })
    ),
};

module.exports = controller;
