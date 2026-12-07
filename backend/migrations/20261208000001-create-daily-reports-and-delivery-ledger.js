'use strict';

const {
    safeCreateTable,
    safeAddColumns,
    safeRemoveColumn,
    safeAddIndex,
} = require('../utils/migration-utils');

async function removeIndexOnce(queryInterface, table, name) {
    const indexes = await queryInterface.showIndex(table);
    if (indexes.some((index) => index.name === name)) {
        await queryInterface.removeIndex(table, name);
    }
}

module.exports = {
    async up(queryInterface, Sequelize) {
        await safeCreateTable(queryInterface, 'daily_reports', {
            id: {
                type: Sequelize.INTEGER,
                primaryKey: true,
                autoIncrement: true,
            },
            uid: {
                type: Sequelize.STRING(32),
                allowNull: false,
                unique: true,
            },
            user_id: {
                type: Sequelize.INTEGER,
                allowNull: false,
                references: { model: 'users', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'CASCADE',
            },
            report_date: {
                type: Sequelize.STRING(10),
                allowNull: false,
            },
            timezone: {
                type: Sequelize.STRING(64),
                allowNull: false,
                defaultValue: 'UTC',
            },
            kind: {
                type: Sequelize.STRING(32),
                allowNull: false,
                defaultValue: 'daily_summary',
            },
            assembly_status: {
                type: Sequelize.STRING(16),
                allowNull: false,
                defaultValue: 'pending',
            },
            assembly_attempts: {
                type: Sequelize.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            assembly_error: {
                type: Sequelize.STRING(500),
                allowNull: true,
            },
            title: {
                type: Sequelize.STRING(200),
                allowNull: true,
            },
            summary_text: {
                type: Sequelize.TEXT,
                allowNull: true,
            },
            snapshot: {
                type: Sequelize.JSON,
                allowNull: true,
            },
            assembled_at: {
                type: Sequelize.DATE,
                allowNull: true,
            },
            created_at: {
                type: Sequelize.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
            updated_at: {
                type: Sequelize.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
        });

        await safeAddIndex(
            queryInterface,
            'daily_reports',
            ['user_id', 'report_date', 'kind'],
            {
                name: 'daily_reports_user_date_kind',
                unique: true,
            }
        );
        await safeAddIndex(
            queryInterface,
            'daily_reports',
            ['assembly_status'],
            { name: 'daily_reports_assembly_status' }
        );

        await safeAddColumns(queryInterface, 'webhooks', [
            {
                name: 'disabled_at',
                definition: { type: Sequelize.DATE, allowNull: true },
            },
            {
                name: 'disabled_failure_count',
                definition: { type: Sequelize.INTEGER, allowNull: true },
            },
        ]);

        await safeAddColumns(queryInterface, 'webhook_deliveries', [
            {
                name: 'event_key',
                definition: { type: Sequelize.STRING(32), allowNull: true },
            },
            {
                name: 'report_id',
                definition: {
                    type: Sequelize.INTEGER,
                    allowNull: true,
                    references: { model: 'daily_reports', key: 'id' },
                    onUpdate: 'CASCADE',
                    onDelete: 'CASCADE',
                },
            },
            {
                name: 'confirmed_at',
                definition: { type: Sequelize.DATE, allowNull: true },
            },
            {
                name: 'accepted_attempts',
                definition: {
                    type: Sequelize.INTEGER,
                    allowNull: false,
                    defaultValue: 0,
                },
            },
        ]);

        // Backfill stable identity for older delivery rows.
        await queryInterface.sequelize.query(
            `UPDATE webhook_deliveries SET event_key = uid WHERE event_key IS NULL`
        );

        await safeAddIndex(
            queryInterface,
            'webhook_deliveries',
            ['event_key'],
            {
                name: 'webhook_deliveries_event_key',
            }
        );
        await safeAddIndex(
            queryInterface,
            'webhook_deliveries',
            ['report_id'],
            {
                name: 'webhook_deliveries_report_id',
            }
        );
        await safeAddIndex(
            queryInterface,
            'webhook_deliveries',
            ['webhook_id', 'report_id'],
            {
                name: 'webhook_deliveries_webhook_report_unique',
                unique: true,
            }
        );
    },

    async down(queryInterface) {
        await removeIndexOnce(
            queryInterface,
            'webhook_deliveries',
            'webhook_deliveries_webhook_report_unique'
        );
        await removeIndexOnce(
            queryInterface,
            'webhook_deliveries',
            'webhook_deliveries_report_id'
        );
        await removeIndexOnce(
            queryInterface,
            'webhook_deliveries',
            'webhook_deliveries_event_key'
        );
        await safeRemoveColumn(
            queryInterface,
            'webhook_deliveries',
            'accepted_attempts'
        );
        await safeRemoveColumn(
            queryInterface,
            'webhook_deliveries',
            'confirmed_at'
        );
        await safeRemoveColumn(
            queryInterface,
            'webhook_deliveries',
            'report_id'
        );
        await safeRemoveColumn(
            queryInterface,
            'webhook_deliveries',
            'event_key'
        );
        await safeRemoveColumn(
            queryInterface,
            'webhooks',
            'disabled_failure_count'
        );
        await safeRemoveColumn(queryInterface, 'webhooks', 'disabled_at');
        await queryInterface.dropTable('daily_reports');
    },
};
