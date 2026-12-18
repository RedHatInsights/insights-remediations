'use strict';

const ResolutionPlay = require('./ResolutionPlay');
const {notNil} = require('../../util/preconditions');
const PACKAGE_TEMPLATE = require('../../templates/static').patchman.packages;

module.exports = class ErratumPlay extends ResolutionPlay {

    constructor (id, hosts, resolution, description) {
        super(id, hosts, resolution, description);
        this.erratum = notNil(id.issue);
    }

    // prefix prepended to the issue identifier in the rendered ansible command
    // (e.g. "--cve ", "--advisory "); subclasses override as needed
    static getIssuePrefix () {
        return '';
    }

    // template used when multiple plays of this type get aggregated into one play
    static getAggregateTemplate () {
        return PACKAGE_TEMPLATE;
    }

    getTemplateParameters () {
        const params = super.getTemplateParameters();
        params.ISSUES = this.constructor.getIssuePrefix() + this.erratum;
        params.REQUIRES_REBOOT = this.needsReboot();
        return params;
    }
};
