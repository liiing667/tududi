const { DataTypes } = require('sequelize');
const { uid } = require('../utils/uid');

module.exports = (sequelize) => {
    const InboxItem = sequelize.define(
        'InboxItem',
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
            content: {
                type: DataTypes.TEXT,
                allowNull: false,
            },
            title: {
                type: DataTypes.TEXT,
                allowNull: true,
            },
            status: {
                type: DataTypes.STRING,
                allowNull: false,
                defaultValue: 'added',
            },
            source: {
                type: DataTypes.STRING,
                allowNull: false,
            },
            user_id: {
                type: DataTypes.INTEGER,
                allowNull: false,
                references: {
                    model: 'users',
                    key: 'id',
                },
            },
            suggested_type: {
                type: DataTypes.STRING,
                allowNull: true,
            },
            suggested_reason: {
                type: DataTypes.STRING,
                allowNull: true,
            },
            parsed_tags: {
                type: DataTypes.JSON,
                allowNull: true,
            },
            parsed_projects: {
                type: DataTypes.JSON,
                allowNull: true,
            },
            cleaned_content: {
                type: DataTypes.TEXT,
                allowNull: true,
            },
            // Conversion is a multi-step workflow: the target row is created
            // first and its files are moved afterwards. A failed file move
            // leaves the item in 'added' with conversion_status='partial', so
            // the UI can offer a retry without creating a second target.
            conversion_status: {
                type: DataTypes.STRING,
                allowNull: true,
            },
            target_type: {
                type: DataTypes.STRING,
                allowNull: true,
            },
            target_uid: {
                type: DataTypes.STRING,
                allowNull: true,
            },
            conversion_attempts: {
                type: DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            last_conversion_error: {
                type: DataTypes.TEXT,
                allowNull: true,
            },
            conversion_history: {
                type: DataTypes.JSON,
                allowNull: true,
            },
        },
        {
            tableName: 'inbox_items',
            indexes: [
                {
                    fields: ['user_id'],
                },
            ],
        }
    );

    return InboxItem;
};
