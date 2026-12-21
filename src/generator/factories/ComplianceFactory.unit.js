'use strict';

const { applyValueOverrides } = require('./ComplianceFactory');

const TEMPLATE = `
- name: Example play
  hosts: '@@HOSTS@@'
  become: true
  vars:
    insights_signature_exclude: /hosts,/vars/insights_signature,/vars/var_accounts_password_minlen_login_defs
    var_accounts_password_minlen_login_defs: '8'
    var_not_excluded: keep
  tasks:
    - name: noop
      debug:
        msg: hi
`.trim();

describe('ComplianceFactory.applyValueOverrides', function () {
    test('returns the template when overrides are missing or not a map', () => {
        expect(applyValueOverrides(TEMPLATE, null, 'ssg:test')).toBe(TEMPLATE);
        expect(applyValueOverrides(TEMPLATE, undefined, 'ssg:test')).toBe(TEMPLATE);
        expect(applyValueOverrides(TEMPLATE, ['nope'], 'ssg:test')).toBe(TEMPLATE);
        expect(applyValueOverrides(TEMPLATE, 'nope', 'ssg:test')).toBe(TEMPLATE);
    });

    test('overwrites an existing excluded var and keeps @@HOSTS@@', () => {
        const result = applyValueOverrides(TEMPLATE, {
            var_accounts_password_minlen_login_defs: '180'
        }, 'ssg:test');

        expect(result).toContain('var_accounts_password_minlen_login_defs: "180"');
        expect(result).toContain('@@HOSTS@@');
        expect(result).not.toContain("var_accounts_password_minlen_login_defs: '8'");
    });

    test('skips vars that are not excluded or not in the play', () => {
        const result = applyValueOverrides(TEMPLATE, {
            var_accounts_password_minlen_login_defs: '90',
            var_not_excluded: 'nope',
            var_missing: 'x'
        }, 'ssg:issue');

        expect(result).toContain('var_accounts_password_minlen_login_defs: "90"');
        expect(result).toContain('var_not_excluded: keep');
        expect(result).not.toContain('var_missing');
        expect(result).not.toContain('nope');
    });

    test('skips a non-string value', () => {
        const result = applyValueOverrides(TEMPLATE, {
            var_accounts_password_minlen_login_defs: 180
        }, 'ssg:issue');

        expect(result).toBe(TEMPLATE);
    });

    test('encodes multiline values as a single YAML line', () => {
        const result = applyValueOverrides(TEMPLATE, {
            var_accounts_password_minlen_login_defs: 'line1\nline2'
        }, 'ssg:issue');

        expect(result).toContain('var_accounts_password_minlen_login_defs: "line1\\nline2"');
        expect(result.split('\n').some(line => line.includes('var_accounts_password_minlen_login_defs:'))).toBe(true);
    });

    test('skips Jinja expressions in values', () => {
        expect(applyValueOverrides(TEMPLATE, {
            var_accounts_password_minlen_login_defs: "{{ lookup('pipe', 'id') }}"
        }, 'ssg:issue')).toBe(TEMPLATE);

        expect(applyValueOverrides(TEMPLATE, {
            var_accounts_password_minlen_login_defs: '{% raw %}x{% endraw %}'
        }, 'ssg:issue')).toBe(TEMPLATE);
    });
});
