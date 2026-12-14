'use strict';

module.exports = {
    async up (q, {JSONB}) {
        await q.addColumn('remediation_issues',
            'value_overrides', {
                type: JSONB,
                allowNull: true,
                defaultValue: null
            }
        );

        // NULL (no overrides) or a JSON object (not array/string/number).
        await q.sequelize.query(`
            ALTER TABLE remediation_issues
            ADD CONSTRAINT remediation_issues_value_overrides_is_object
            CHECK (
                value_overrides IS NULL
                OR jsonb_typeof(value_overrides) = 'object'
            )
        `);

        // NULL, or an object whose values are strings and whose keys match var_*.
        // jsonb_path_exists is a function call. CHECK cannot contain a subquery (jsonb_each).
        await q.sequelize.query(`
            ALTER TABLE remediation_issues
            ADD CONSTRAINT remediation_issues_value_overrides_entries
            CHECK (
                value_overrides IS NULL
                OR (
                    jsonb_typeof(value_overrides) = 'object'
                    AND NOT jsonb_path_exists(
                        value_overrides,
                        '$.keyvalue() ? (@.value.type() != "string" || !(@.key like_regex "^var_[A-Za-z0-9_]+$"))'
                    )
                )
            )
        `);
    },

    async down (q) {
        await q.sequelize.query(`
            ALTER TABLE remediation_issues
            DROP CONSTRAINT IF EXISTS remediation_issues_value_overrides_entries
        `);
        await q.sequelize.query(`
            ALTER TABLE remediation_issues
            DROP CONSTRAINT IF EXISTS remediation_issues_value_overrides_is_object
        `);
        await q.removeColumn('remediation_issues', 'value_overrides');
    }
};
