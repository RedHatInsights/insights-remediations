'use strict';

const _ = require('lodash');
const yaml = require('js-yaml');
const { request, auth } = require('../../test');

// one host shared by every issue so a play per issueType is forced to coexist
// with the others when the aggregator groups plays by host
const HOST = '56db4b54-6273-48dc-b0be-41eb4dc87c7f';

// removes a previous run's plan of the same name so repeated local runs
// (without resetting the test db) don't collide on the unique plan name
async function deletePlanByName (plan_name, owner = auth.testWrite) {
    const result = await request.get(`/v1/remediations?filter=${plan_name}`).set(owner);
    const id = _.get(result, 'body.data[0].id');

    if (id) {
        await request.delete(`/v1/remediations/${id}`).set(owner);
    }
}

describe('playbook with every issueType', () => {
    const PLAN_NAME = 'all issueTypes playbook';

    beforeAll(() => deletePlanByName(PLAN_NAME));
    afterAll(() => deletePlanByName(PLAN_NAME));

    test('creates a plan with a cve, erratum and package issue, and downloads a correct playbook', async () => {
        const { body } = await request
        .post('/v1/remediations')
        .set(auth.testWrite)
        .send({
            name: PLAN_NAME,
            add: {
                systems: [HOST],
                issues: [
                    {id: 'vulnerabilities:CVE-2017-17712'},        // issueType: cve
                    {id: 'vulnerabilities:RHSA-2018:0502'},        // issueType: erratum
                    {id: 'patch-package:rpm-4.14.2-37.el8.x86_64'} // issueType: package
                ]
            }
        })
        .expect(201);

        const { text: playbookYaml } = await request
        .get(`/v1/remediations/${body.id}/playbook`)
        .set(auth.testWrite)
        .expect(200);

        const plays = yaml.load(playbookYaml);

        const cvePlay = plays.find(play => play.vars && play.vars.insights_issues === '--cve CVE-2017-17712');
        const erratumPlay = plays.find(play => play.vars && play.vars.insights_issues === '--advisory RHSA-2018:0502');
        const packagePlay = plays.find(play => play.vars && play.vars.insights_issues === 'rpm-4.14.2-37.el8.x86_64');

        // RHINENG-34014: erratumPlayAggregator only partitions plays into "cve" and
        // "everything else" buckets, so the erratum and package plays above - both
        // targeting the same host - get merged into a single play that renders with
        // the first play's template/issueType, mangling the other play's command
        // (e.g. "--advisory RHSA-2018:0502 --advisory rpm-4.14.2-37.el8.x86_64").
        // Each issueType must still produce its own correctly-formatted play.
        expect(cvePlay).toBeDefined();
        expect(erratumPlay).toBeDefined();
        expect(packagePlay).toBeDefined();

        expect(cvePlay.name).toBe('update vulnerable packages');
        expect(erratumPlay.name).toBe('update packages');
        expect(packagePlay.name).toBe('update packages');
    });
});

describe('playbook with multiple issues per issueType', () => {
    // each issueType gets its own host so same-type aggregation can be verified
    // without also triggering the cross-type merge bug covered above (RHINENG-34014)
    const CVE_HOST = 'f5ce853a-c922-46f7-bd82-50286b7d8459';
    const ERRATUM_HOST = '2e9c9324-d42f-461f-b35f-706e667e713a';
    const PACKAGE_HOST = '7f3d9680-c7dc-4c63-911b-c7037c19214c';
    const PLAN_NAME = 'interleaved issueTypes aggregation';

    beforeAll(() => deletePlanByName(PLAN_NAME));
    afterAll(() => deletePlanByName(PLAN_NAME));

    test('aggregates two issues of each issueType, interleaved, into one play per type', async () => {
        const { body } = await request
        .post('/v1/remediations')
        .set(auth.testWrite)
        .send({
            name: PLAN_NAME,
            add: {
                // issues are interleaved by issueType rather than grouped, to make sure
                // aggregation groups by type/host and not by request order
                issues: [
                    {id: 'vulnerabilities:CVE-2017-17712', systems: [CVE_HOST]},             // cve
                    {id: 'vulnerabilities:RHSA-2018:0502', systems: [ERRATUM_HOST]},         // erratum
                    {id: 'patch-package:rpm-4.14.2-37.el8.x86_64', systems: [PACKAGE_HOST]}, // package
                    {id: 'vulnerabilities:CVE-2017-5715', systems: [CVE_HOST]},              // cve
                    {id: 'vulnerabilities:RHSA-2017:1852', systems: [ERRATUM_HOST]},         // erratum
                    {id: 'patch-package:systemd-239-13.el8_0.5.x86_64', systems: [PACKAGE_HOST]} // package
                ]
            }
        })
        .expect(201);

        const { text: playbookYaml } = await request
        .get(`/v1/remediations/${body.id}/playbook`)
        .set(auth.testWrite)
        .expect(200);

        const plays = yaml.load(playbookYaml);

        const cvePlay = plays.find(play => play.vars &&
            play.vars.insights_issues === '--cve CVE-2017-17712 --cve CVE-2017-5715');
        const erratumPlay = plays.find(play => play.vars &&
            play.vars.insights_issues === '--advisory RHSA-2017:1852 --advisory RHSA-2018:0502');
        const packagePlay = plays.find(play => play.vars &&
            play.vars.insights_issues === 'rpm-4.14.2-37.el8.x86_64 systemd-239-13.el8_0.5.x86_64');

        // each pair of same-type issues should be merged into a single play...
        expect(cvePlay).toBeDefined();
        expect(erratumPlay).toBeDefined();
        expect(packagePlay).toBeDefined();

        expect(cvePlay.name).toBe('update vulnerable packages');
        expect(erratumPlay.name).toBe('update packages');
        expect(packagePlay.name).toBe('update packages');

        // ...and not duplicated as individual, unaggregated plays
        const issuesVars = plays.filter(play => play.vars).map(play => play.vars.insights_issues);
        expect(issuesVars).not.toContain('--cve CVE-2017-17712');
        expect(issuesVars).not.toContain('--cve CVE-2017-5715');
        expect(issuesVars).not.toContain('--advisory RHSA-2018:0502');
        expect(issuesVars).not.toContain('--advisory RHSA-2017:1852');
        expect(issuesVars).not.toContain('rpm-4.14.2-37.el8.x86_64');
        expect(issuesVars).not.toContain('systemd-239-13.el8_0.5.x86_64');
    });
});
