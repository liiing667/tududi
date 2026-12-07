const { DataTypes } = require('sequelize');
const { uid } = require('../utils/uid');

// One event sent, or still to send, to one webhook. `payload` is the exact
// JSON body, so a retry sends the same bytes and the same signature input.
// Status moves pending -> sending -> delivered, or back to pending with a
// later `next_attempt_at` until the attempts run out and it is 'failed'.
module.exports = (sequelize) => {
    const WebhookDelivery = sequelize.define(
        'WebhookDelivery',
        {
            id: {
                type: DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
            },
            uid: {
                type: DataTypes.STRING,
                allowNull: false,
                unique: true,
                defaultValue: uid,
            },
            // Stable logical event identity. Ordinary events use the delivery
            // uid; a daily report uses the immutable DailyReport.uid so every
            // automatic retry and manual recovery sends the same event id.
            event_key: {
                type: DataTypes.STRING(32),
                allowNull: true,
            },
            report_id: {
                type: DataTypes.INTEGER,
                allowNull: true,
                references: { model: 'daily_reports', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'CASCADE',
            },
            webhook_id: {
                type: DataTypes.INTEGER,
                allowNull: false,
                references: { model: 'webhooks', key: 'id' },
            },
            event: {
                type: DataTypes.STRING(64),
                allowNull: false,
            },
            payload: {
                type: DataTypes.TEXT,
                allowNull: false,
            },
            status: {
                type: DataTypes.STRING(16),
                allowNull: false,
                defaultValue: 'pending',
            },
            attempts: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            next_attempt_at: {
                type: DataTypes.DATE,
                allowNull: true,
            },
            response_status: {
                type: DataTypes.INTEGER,
                allowNull: true,
            },
            error: {
                type: DataTypes.STRING(500),
                allowNull: true,
            },
            delivered_at: {
                type: DataTypes.DATE,
                allowNull: true,
            },
            // Set only after the receiver success and the delivery/receipt
            // ledger commit in the same database transaction.
            confirmed_at: {
                type: DataTypes.DATE,
                allowNull: true,
            },
            // Number of receiver acceptances whose receipt was durably recorded.
            accepted_attempts: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
        },
        {
            tableName: 'webhook_deliveries',
            indexes: [
                {
                    fields: ['status', 'next_attempt_at'],
                    name: 'webhook_deliveries_status_next',
                },
                {
                    fields: ['webhook_id', 'created_at'],
                    name: 'webhook_deliveries_webhook_created',
                },
                {
                    fields: ['event_key'],
                    name: 'webhook_deliveries_event_key',
                },
                {
                    fields: ['report_id'],
                    name: 'webhook_deliveries_report_id',
                },
                {
                    fields: ['webhook_id', 'report_id'],
                    name: 'webhook_deliveries_webhook_report_unique',
                    unique: true,
                },
            ],
        }
    );

    return WebhookDelivery;
};
