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
    },

    async down (q) {
        await q.removeColumn('remediation_issues', 'value_overrides');
    }
};
