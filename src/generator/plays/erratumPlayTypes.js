'use strict';

const CveErratumPlay = require('./CveErratumPlay');
const AdvisoryErratumPlay = require('./AdvisoryErratumPlay');
const PackageErratumPlay = require('./PackageErratumPlay');

const PLAY_TYPES_BY_ISSUE_TYPE = new Map([
    ['cve', CveErratumPlay],
    ['erratum', AdvisoryErratumPlay],
    ['package', PackageErratumPlay]
]);

// resolves the ErratumPlay subclass for a resolution's issueType, falling back to
// PackageErratumPlay (package-style formatting) for any other/unknown issueType so
// it still aggregates with genuine "package" plays on the same host
exports.forIssueType = function (issueType) {
    return PLAY_TYPES_BY_ISSUE_TYPE.get(issueType) || PackageErratumPlay;
};
