'use strict';

const ErratumPlay = require('./ErratumPlay');
const CVES_TEMPLATE = require('../../templates/static').vulnerabilities.cves;

module.exports = class CveErratumPlay extends ErratumPlay {

    static getIssuePrefix () {
        return '--cve ';
    }

    static getAggregateTemplate () {
        return CVES_TEMPLATE;
    }
};
