'use strict';

const P = require('bluebird');
const yaml = require('js-yaml');
const log = require('../../util/log');
const ResolutionPlay = require('../plays/ResolutionPlay');
const Factory = require('./Factory');

// Replace one existing "key: value" line. Leaves the rest of the signed snippet unchanged.
// Do not reject newlines: some SSG values (e.g. login banners) include them. JSON.stringify
// keeps the replacement on one YAML line so the signed template shape stays intact.
function replaceVarLine (template, key, value) {
    const encoded = JSON.stringify(value);
    const lines = template.split('\n');
    let replaced = false;

    const next = lines.map(line => {
        const match = /^([ \t]*)([A-Za-z0-9_]+):[ \t]*.*$/.exec(line);
        if (!replaced && match && match[2] === key) {
            replaced = true;
            return `${match[1]}${key}: ${encoded}`;
        }

        return line;
    });

    return replaced ? next.join('\n') : template;
}

// Overwrite play vars from a stored value_overrides map.
// Only vars that already exist and are listed on insights_signature_exclude are changed.
function applyValueOverrides (templateString, valueOverrides, issueId) {
    if (valueOverrides == null) {
        return templateString;
    }

    if (typeof valueOverrides !== 'object' || Array.isArray(valueOverrides)) {
        log.warn({ issue_id: issueId }, `Skipping value_overrides on issue ${issueId}: expected an object of string values.`);
        return templateString;
    }

    let parsed;
    try {
        parsed = yaml.load(templateString);
    } catch (e) {
        log.warn({ issue_id: issueId, err: e }, `Skipping value_overrides on issue ${issueId}: play template is not valid YAML.`);
        return templateString;
    }

    const play = Array.isArray(parsed) ? parsed[0] : null;
    if (!play || !play.vars || typeof play.vars !== 'object') {
        return templateString;
    }

    const excludePaths = new Set(
        String(play.vars.insights_signature_exclude || '')
        .split(',')
        .map(path => path.trim())
        .filter(Boolean)
    );

    let result = templateString;

    for (const [key, value] of Object.entries(valueOverrides)) {
        if (typeof value !== 'string') {
            log.warn({ issue_id: issueId, var: key }, `Skipping tailored value for ${key} on issue ${issueId}: value is not a string.`);
            continue;
        }

        if (value.includes('{{') || value.includes('{%')) {
            log.warn({ issue_id: issueId, var: key }, `Skipping tailored value for ${key} on issue ${issueId}: Jinja expressions are not allowed.`);
            continue;
        }

        if (!Object.prototype.hasOwnProperty.call(play.vars, key)) {
            log.warn({ issue_id: issueId, var: key }, `Skipping tailored value for ${key} on issue ${issueId}: variable is not in the play vars.`);
            continue;
        }

        if (!excludePaths.has(`/vars/${key}`)) {
            log.warn(
                { issue_id: issueId, var: key },
                // eslint-disable-next-line max-len
                `Skipping tailored value for ${key} on issue ${issueId}: variable is not listed in insights_signature_exclude; applying it would invalidate the playbook signature.`
            );
            continue;
        }

        const updated = replaceVarLine(result, key, value);
        if (updated === result) {
            log.warn({ issue_id: issueId, var: key }, `Skipping tailored value for ${key} on issue ${issueId}: could not find the var line in the template.`);
            continue;
        }

        result = updated;
    }

    return result;
}

module.exports = class ComplianceFactory extends Factory {

    async createPlay ({id, hosts, resolution, value_overrides}, strict = true) {
        // Lazy require avoids a cycle: issues -> SSGHandler -> ComplianceFactory.
        const issues = require('../../issues');
        const handler = issues.getHandler(id);

        const [resolutions, { description }] = await P.all([
            handler.getResolutionResolver().resolveResolutions(id),
            handler.getIssueDetails(id)
        ]);

        const disambiguatedResolution = this.disambiguate(resolutions, resolution, id, strict);
        disambiguatedResolution.template.data = applyValueOverrides(
            disambiguatedResolution.template.data,
            value_overrides,
            id.full
        );
        return new ResolutionPlay(id, hosts, disambiguatedResolution, description);
    }
};

module.exports.applyValueOverrides = applyValueOverrides;
