'use strict';

const erratumPlayAggregator = require('./erratumPlayAggregator');
const erratumPlayTypes = require('./plays/erratumPlayTypes');
const ErratumPlay = require('./plays/ErratumPlay');

function makeClassNamed (name) {
    const PlayClass = class extends ErratumPlay {};
    Object.defineProperty(PlayClass, 'name', {value: name});
    return PlayClass;
}

function buildErratumPlay (issue, issueType, hosts) {
    const id = {full: `erratum:${issue}|fix`, issue};
    const resolution = {
        type: 'fix',
        issueType,
        version: '1',
        needsReboot: false,
        needsDiagnosis: false,
        render: () => ''
    };

    const ErratumPlayType = erratumPlayTypes.forIssueType(issueType);
    return new ErratumPlayType(id, hosts, resolution, `Fixes ${issue}`);
}

describe('erratumPlayAggregator', () => {

    test('aggregates multiple plays of the same issueType targeting the same hosts', () => {
        const hosts = ['host1'];
        const plays = [
            buildErratumPlay('RHSA-2024:0001', 'erratum', hosts),
            buildErratumPlay('RHSA-2024:0002', 'erratum', hosts)
        ];

        const result = erratumPlayAggregator.process(plays);

        expect(result).toHaveLength(1);
        expect(result[0].issues).toBe('--advisory RHSA-2024:0001 --advisory RHSA-2024:0002');
    });

    // RHINENG-34014: plays of different issueTypes (e.g. erratum vs. package)
    // targeting the same hosts must stay independent instead of being merged
    // into a single play that renders with the wrong template/command format.
    test('does not aggregate plays of different issueTypes targeting the same hosts', () => {
        const hosts = ['host1'];
        const erratumPlay = buildErratumPlay('RHSA-2024:0001', 'erratum', hosts);
        const packagePlay = buildErratumPlay('bash-5.1.8-1.el9', 'package', hosts);

        const result = erratumPlayAggregator.process([erratumPlay, packagePlay]);

        expect(result).toHaveLength(2);
        expect(result).toContain(erratumPlay);
        expect(result).toContain(packagePlay);
    });

    // an unrecognized issueType falls back to PackageErratumPlay, so it should
    // still aggregate with genuine "package" plays targeting the same hosts
    test('aggregates an unrecognized issueType with genuine package plays', () => {
        const hosts = ['host1'];
        const packagePlay = buildErratumPlay('bash-5.1.8-1.el9', 'package', hosts);
        const unknownPlay = buildErratumPlay('vim-9.0-1.el9', 'some-future-type', hosts);

        const result = erratumPlayAggregator.process([packagePlay, unknownPlay]);

        expect(result).toHaveLength(1);
        expect(result[0].issues).toBe('bash-5.1.8-1.el9 vim-9.0-1.el9');
    });

    // grouping must use the constructor reference, not play.constructor.name, so
    // two genuinely distinct classes that happen to share a name stay independent
    test('does not aggregate plays whose constructors share a name but are distinct classes', () => {
        const hosts = ['host1'];
        const ClassA = makeClassNamed('SameName');
        const ClassB = makeClassNamed('SameName');
        const resolution = {type: 'fix', version: '1', needsReboot: false, needsDiagnosis: false, render: () => ''};

        const playA = new ClassA({full: 'erratum:a|fix', issue: 'a'}, hosts, resolution, 'Fixes a');
        const playB = new ClassB({full: 'erratum:b|fix', issue: 'b'}, hosts, resolution, 'Fixes b');

        const result = erratumPlayAggregator.process([playA, playB]);

        expect(result).toHaveLength(2);
        expect(result).toContain(playA);
        expect(result).toContain(playB);
    });
});
