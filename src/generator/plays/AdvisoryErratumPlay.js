'use strict';

const ErratumPlay = require('./ErratumPlay');
const ERRATA_TEMPLATE = require('../../templates/static').patchman.errata;

module.exports = class AdvisoryErratumPlay extends ErratumPlay {

    static getIssuePrefix () {
        return '--advisory ';
    }

    static getAggregateTemplate () {
        return ERRATA_TEMPLATE;
    }
};
