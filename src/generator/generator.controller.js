'use strict';

const _ = require('lodash');
const P = require('bluebird');
const etag = require('etag');

const errors = require('../errors');
const queries = require('../remediations/remediations.queries');
const templates = require('../templates/static');
const SpecialPlay = require('./plays/SpecialPlay');
const format = require('./format');
const identifiers = require('../util/identifiers');
const erratumPlayAggregator = require('./erratumPlayAggregator');
const patchman = require('../connectors/patchman');
const issueManager = require('../issues');
const log = require('../util/log');
const trace = require('../util/trace');
const db = require('../db');
const probes = require('../probes');
const { commit } = require('../util/version');

exports.normalizeIssues = function (issues) {
    _.forEach(issues, issue => {
        issue.id = issue.issue_id;
        issue.systems = _.map(issue.systems, 'system_id');
    });

    return issues;
};

exports.playbookPipeline = async function ({issues, auto_reboot = true}, remediation = false, strict = true, localhost = false) {
    trace.enter('generator.controller.playbookPipeline');

    trace.event('Fetch systems...');
    // Use return value to get issues with empty systems filtered out (when strict=false)
    issues = await exports.resolveSystems(issues, strict);

    trace.event('Parse issue identifiers...');
    _.forEach(issues, issue => {
        issue.id = identifiers.parse(issue.id);
        trace.event(`issue.id = ${issue.id}`);
    });

    const patchmanSystemIds = _(issues)
        .filter(i => i.id.app === 'patch-advisory')
        .flatMap('systems')
        .map('id')
        .uniq()
        .value();

    const templateSystemIdsPromise = patchmanSystemIds.length > 0
        ? patchman.getTemplateSystemIds(patchmanSystemIds).catch(e => {
            log.warn(e, 'failed to query patchman for template systems, skipping subscription refresh play');
            return new Set();
        })
        : Promise.resolve(new Set());

    // In localhost mode every play targets 'localhost' (see below), so the subscription-refresh
    // play must too, rather than the real hostname/UUID behind a template-managed system id.
    const systemIdToHostMap = new Map();
    issues.forEach(issue => {
        issue.systems.forEach(({id, host}) => {
            systemIdToHostMap.set(id, localhost ? 'localhost' : host);
        });
    });

    trace.event('Get play snippets for each issue...');
    issues = await P.map(issues, issue => issueManager.getPlayFactory(issue.id).createPlay(issue, strict).catch((e) => {
        trace.event(`Caught error getting snippet for: ${JSON.stringify(issue.id)}`);
        trace.event(`(error: ${JSON.stringify(e)})`)

        // Always throw an error if an issue cannot be added to the playbook
        // to prevent generating partial playbooks with missing issues
        probes.failedGeneration(`failed to get snippet for issue: ${issue.id}`);
        throw e;
    })).filter(issue => issue);

    if (issues.length === 0) {
        trace.leave('Returning: no issues');
        return;
    }

    if (localhost) {
        trace.event('Set hosts to \'localhost\'...');
        issues.forEach(issue => {
            issue.hosts = ['localhost'];
        });
    }

    // canonical playbook definition allows us to reconstruct the playbook some time later
    const definition = {
        version: commit,
        auto_reboot,
        issues: issues.map(({id, resolution, hosts}) => ({
            id: id.full,
            resolution: resolution.type,
            version: resolution.version || null,
            hosts}))
    };

    trace.event('Aggregate erratum plays...');
    issues = erratumPlayAggregator.process(issues);

    // Add subscriptionRefresh special play if there are any template-managed targets
    if (patchmanSystemIds.length > 0) {
        trace.event('Add subscription-manager refresh play...');
        issues = await addSubscriptionRefreshPlay(issues, templateSystemIdsPromise, systemIdToHostMap);
    }

    // Add play that generates a new Compliance report when there are Compliance(ssg) issues
    const complianceIssue = _.some(issues, issue => issue.id.app === 'ssg');
    if (complianceIssue) {
        trace.event('Generate new Compliance report...');
        issues = addComplianceReportPlay(issues);
    }

    trace.event('Add reboot play...');
    issues = addRebootPlay(issues, auto_reboot, localhost);

    // post run check-in is already included in the localhost reboot snippet...
    if ( !(localhost && auto_reboot)) {
        trace.event('Add post run check-in play...');
        issues = addPostRunCheckIn(issues);
    }

    trace.event('Add dianosis play...');
    issues = addDiagnosisPlay(issues, remediation);

    trace.event('Render yaml...');
    const yaml = format.render(issues, remediation);

    trace.event('Validate yaml...')
    format.validate(yaml);

    trace.leave();
    return { yaml, definition };
};

exports.generate = errors.async(async function (req, res) {
    trace.enter('generator.controller.generate');

    const input = { ...req.body };

    // Sort issues by precedence (NULLS LAST), otherwise maintain original request order
    input.issues = _.orderBy(input.issues, [issue => issue.precedence == null ? 1 : 0, 'precedence']);

    trace.event(`generate playbook for: ${JSON.stringify(input)}`);
    const playbook = await exports.playbookPipeline(input);

    trace.leave();
    return exports.send(req, res, playbook);
});

/**
 * Resolves system IDs to hostnames by first checking the local systems table,
 * then falling back to Inventory for any missing systems.
 * Does not mutate the issue objects passed in; returns new issue objects whose `systems` array
 * is replaced with `{id, host}` pairs (pruned to systems that actually resolved), and whose
 * `hosts` property is the corresponding list of resolved hostnames.
 *
 * @param {Array} issues - Array of issue objects, each containing a `systems` array of system IDs
 * @param {boolean} strict - Controls error handling for missing systems:
 *   - true (default): Throws UNKNOWN_SYSTEM error if any system ID is not found
 *   - false: Filters out missing systems from hosts and removes issues with no valid systems/hosts
 *
 * Returns a new array of new issue objects with `systems` ({id, host} pairs) and `hosts` added.
 * Issues with no valid hosts are removed (strict=false only). Systems fetched from Inventory are
 * stored locally for future lookups.
 */
exports.resolveSystems = async function (issues, strict = true) {
    trace.enter('generator.controller.resolveSystems');

    const systemIds = _(issues).flatMap('systems').uniq().value();
    if (systemIds.length <= 25) { // avoid logging huge list...
        trace.event(`System IDs: ${JSON.stringify(systemIds)}`);
    }

    trace.event('Get system details...');
    let systems;
    try {
        systems = await queries.getPlanSystemsDetails(systemIds, strict, true);
    } catch (e) {
        if (e.error?.code === 'UNKNOWN_SYSTEM') {
            probes.failedGeneration('unknown system(s)');
        }
        throw e;
    }

    // Build issue.systems/issue.hosts from resolved system ids: ansible_host → hostname → system id
    // Skip system ids that weren't found in the local systems table or Inventory
    // Construct new issue objects rather than mutating the ones passed in
    trace.event('Filter systems and map to hosts...');
    issues = issues.map(issue => {
        const resolvedSystems = issue.systems
            // eslint-disable-next-line security/detect-object-injection
            .filter(id => id in systems)
            // eslint-disable-next-line security/detect-object-injection
            .map(id => ({id, host: systems[id].ansible_host || systems[id].hostname || id}));

        return {
            ...issue,
            systems: resolvedSystems,
            hosts: resolvedSystems.map(({host}) => host)
        };
    });

    // Remove issues that have no issue.hosts after filtering
    // For strict=true this is a no-op since no systems should have been filtered out
    issues = _.filter(issues, issue => issue.hosts.length > 0);

    trace.leave();
    return issues;
};

function addRebootPlay (plays, autoReboot = true, localhost = false) {
    const rebootRequiringPlays = _.filter(plays, play => play.needsReboot());
    if (rebootRequiringPlays.length === 0) {
        return plays;
    }

    const hosts = _(rebootRequiringPlays).flatMap('hosts').uniq().sort().value();

    if (localhost) {
        return [
            ...plays,
            // eslint-disable-next-line max-len
            new SpecialPlay('special:reboot', hosts, autoReboot ? templates.special.rebootLocalHost : templates.special.rebootSuppressed)
        ];
    }

    return [
        ...plays,
        new SpecialPlay('special:reboot', hosts, autoReboot ? templates.special.reboot : templates.special.rebootSuppressed)
    ];
}

function addPostRunCheckIn (plays) {
    const hosts = _(plays).flatMap('hosts').uniq().sort().value();
    return [...plays, new SpecialPlay('special:post-run-check-in', hosts, templates.special.postRunCheckIn)];
}

function addComplianceReportPlay (plays) {
    const hosts = _(plays).flatMap('hosts').uniq().sort().value();
    return [...plays, new SpecialPlay('compliance:generate-report', hosts, templates.compliance.generateReport)];
}

function addDiagnosisPlay (plays, remediation = false) {
    const diagnosisPlays = plays.filter(play => play.needsDiagnosis());

    if (!diagnosisPlays.length) {
        return plays;
    }

    const hosts = _(diagnosisPlays).flatMap('hosts').uniq().sort().value();
    return [new SpecialPlay('special:diagnosis', hosts, templates.special.diagnosis), ...plays];
}

async function addSubscriptionRefreshPlay (plays, templateSystemIdsPromise, systemIdToHostMap) {
    const templateSystemIds = await templateSystemIdsPromise;

    if (templateSystemIds.size === 0) {
        return plays;
    }

    const hosts = _(Array.from(templateSystemIds))
        .map(id => systemIdToHostMap.get(id))
        .filter()
        .uniq()
        .sort()
        .value();

    if (hosts.length === 0) {
        return plays;
    }

    return [new SpecialPlay('special:subscription-refresh', hosts, templates.special.subscriptionRefresh), ...plays];
}

exports.send = async function (req, res, {yaml, definition}, attachment = false) {
    res.set('Content-type', 'text/vnd.yaml');
    res.set('etag', playbookEtag(yaml));

    if (attachment) {
        res.set('Content-disposition', `attachment;filename="${attachment}"`);
    }

    if (req.stale) {
        probes.playbookGenerated(req, definition, attachment);
        await storePlaybookDefinition(req, definition, attachment);
        res.send(yaml).end();
    } else {
        res.status(304).end();
    }
};

// remove timestamps and version info as versions of playbook templates sometimes change even if the template itself does not
function playbookEtag (playbook) {
    playbook = playbook.replace(/^# Generated by Red Hat Insights on .*$/mg, '#');
    playbook = playbook.replace(/^# Version: .*$/mg, '#');
    return etag(playbook, { weak: true });
}

async function storePlaybookDefinition(req, definition, filename) {
    try {
        await db.PlaybookArchive.create({
            username: _.get(req, 'identity.user.username', ''),
            account_number: _.get(req, 'identity.account_number', ''),
            tenant_org_id: req.identity.org_id,
            filename,
            definition: JSON.stringify(definition)
        });
    } catch (e) {
        log.error(e, 'error storing playbook definition to archive');
    }
}
