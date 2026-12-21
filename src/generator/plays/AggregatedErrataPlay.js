'use strict';

const _ = require('lodash');
const Play = require('./Play');
const version = require('../../util/version');
const {nonEmptyArray} = require('../../util/preconditions');
const HEADER_TEMPLATE = require('../../templates/static').special.headerMulti;

module.exports = class AggregatedErratumPlay extends Play {

    constructor (plays) {
        nonEmptyArray(plays);
        super(plays[0].id, plays[0].hosts);
        this.plays = _.sortBy(plays, 'erratum');

        // all plays here are guaranteed to be the same ErratumPlay subclass -
        // the aggregator groups by host *and* by type before merging
        const PlayType = plays[0].constructor;
        const prefix = PlayType.getIssuePrefix();
        const issues = _.map(this.plays, 'erratum');

        this.template = PlayType.getAggregateTemplate();
        this.issues = prefix ? prefix + _.join(issues, ` ${prefix}`) : _.join(issues, ' ');
    }

    generateHeader () {
        return HEADER_TEMPLATE.render({
            plays: this.plays,
            description: this.description,
            identifier: `${this.plays.map(play => play.id.full).join()},fix`,
            version: `${version.commit || 'unknown'}`
        });
    }

    getTemplateParameters () {
        const params = super.getTemplateParameters();
        params.ISSUES = this.issues;
        params.REQUIRES_REBOOT = this.needsReboot();
        return params;
    }

    render () {
        const header = this.generateHeader();
        const body = this.template.render(this.getTemplateParameters());
        return [header, body].join('\n');
    }

    needsReboot () {
        return _.some(this.plays, play => play.needsReboot());
    }
};
