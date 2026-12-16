'use strict';

const erratumPlayAggregator = require('./erratumPlayAggregator');
const ErratumPlay = require('./plays/ErratumPlay');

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

    return new ErratumPlay(id, hosts, resolution, `Fixes ${issue}`);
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

    // RHINENG-34014: erratumPlayAggregator only partitions plays into "cve" and
    // "everything else" buckets, so plays with different non-cve issueTypes
    // (e.g. erratum vs. package) targeting the same hosts get grouped together
    // and merged into a single AggregatedErratumPlay. That merged play picks
    // its template/format from plays[0].issueType only, silently mis-rendering
    // every play of the other issueType.
    test('does not aggregate plays of different issueTypes targeting the same hosts', () => {
        const hosts = ['host1'];
        const erratumPlay = buildErratumPlay('RHSA-2024:0001', 'erratum', hosts);
        const packagePlay = buildErratumPlay('bash-5.1.8-1.el9', 'package', hosts);

        const result = erratumPlayAggregator.process([erratumPlay, packagePlay]);

        expect(result).toHaveLength(2);
        expect(result).toContain(erratumPlay);
        expect(result).toContain(packagePlay);
    });
});
