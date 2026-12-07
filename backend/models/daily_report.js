const { DataTypes } = require('sequelize');
const { uid } = require('../utils/uid');

// One assembled daily report for one user and one local calendar date.
//
// This record is the assembly ledger. It is intentionally separate from
// WebhookDelivery rows: building the report can fail before any endpoint is
// queued, while delivery can later fail or lose a receipt write after the
// receiver answered. The stable `uid` is also the logical event identity
// sent to every recipient for this report.
module.exports = (sequelize) => {
    const DailyReport = sequelize.define(
        'DailyReport',
        {
            id: {
                type: DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
            },
            uid: {
                type: DataTypes.STRING(32),
                allowNull: false,
                unique: true,
                defaultValue: uid,
            },
            user_id: {
                type: DataTypes.INTEGER,
                allowNull: false,
                references: { model: 'users', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'CASCADE',
            },
            // The user's local YYYY-MM-DD date, not a UTC day.
            report_date: {
                type: DataTypes.STRING(10),
                allowNull: false,
            },
            timezone: {
                type: DataTypes.STRING(64),
                allowNull: false,
                defaultValue: 'UTC',
            },
            kind: {
                type: DataTypes.STRING(32),
                allowNull: false,
                defaultValue: 'daily_summary',
            },
            // 'pending' = row created before assembly,
            // 'ready' = snapshot is frozen and can be delivered/replayed,
            // 'failed' = assembly threw and the stored error can be retried.
            assembly_status: {
                type: DataTypes.STRING(16),
                allowNull: false,
                defaultValue: 'pending',
            },
            assembly_attempts: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            assembly_error: {
                type: DataTypes.STRING(500),
                allowNull: true,
            },
            title: {
                type: DataTypes.STRING(200),
                allowNull: true,
            },
            summary_text: {
                type: DataTypes.TEXT,
                allowNull: true,
            },
            // Exact assembled report data and rendered text used for replay.
            snapshot: {
                type: DataTypes.JSON,
                allowNull: true,
            },
            assembled_at: {
                type: DataTypes.DATE,
                allowNull: true,
            },
        },
        {
            tableName: 'daily_reports',
            indexes: [
                {
                    fields: ['user_id', 'report_date', 'kind'],
                    name: 'daily_reports_user_date_kind',
                    unique: true,
                },
                {
                    fields: ['assembly_status'],
                    name: 'daily_reports_assembly_status',
                },
            ],
        }
    );

    return DailyReport;
};
