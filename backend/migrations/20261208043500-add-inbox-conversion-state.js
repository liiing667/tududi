'use strict';

module.exports = {
    async up(queryInterface, Sequelize) {
        await queryInterface.addColumn('inbox_items', 'conversion_status', {
            type: Sequelize.STRING,
            allowNull: true,
        });
        await queryInterface.addColumn('inbox_items', 'target_type', {
            type: Sequelize.STRING,
            allowNull: true,
        });
        await queryInterface.addColumn('inbox_items', 'target_uid', {
            type: Sequelize.STRING,
            allowNull: true,
        });
        await queryInterface.addColumn('inbox_items', 'conversion_attempts', {
            type: Sequelize.INTEGER,
            allowNull: false,
            defaultValue: 0,
        });
        await queryInterface.addColumn('inbox_items', 'last_conversion_error', {
            type: Sequelize.TEXT,
            allowNull: true,
        });
        await queryInterface.addColumn('inbox_items', 'conversion_history', {
            type: Sequelize.JSON,
            allowNull: true,
        });
    },

    async down(queryInterface) {
        await queryInterface.removeColumn('inbox_items', 'conversion_history');
        await queryInterface.removeColumn(
            'inbox_items',
            'last_conversion_error'
        );
        await queryInterface.removeColumn('inbox_items', 'conversion_attempts');
        await queryInterface.removeColumn('inbox_items', 'target_uid');
        await queryInterface.removeColumn('inbox_items', 'target_type');
        await queryInterface.removeColumn('inbox_items', 'conversion_status');
    },
};
