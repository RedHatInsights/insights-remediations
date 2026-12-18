'use strict';

const ErratumPlay = require('./ErratumPlay');
const CveErratumPlay = require('./CveErratumPlay');
const AdvisoryErratumPlay = require('./AdvisoryErratumPlay');
const PackageErratumPlay = require('./PackageErratumPlay');

const PLAY_TYPES_BY_ISSUE_TYPE = new Map([
    ['cve', CveErratumPlay],
    ['erratum', AdvisoryErratumPlay],
    ['package', PackageErratumPlay]
]);

// resolves the ErratumPlay subclass for a resolution's issueType, falling back to
// the base ErratumPlay (package-style formatting) for any other/unknown issueType
exports.forIssueType = function (issueType) {
    return PLAY_TYPES_BY_ISSUE_TYPE.get(issueType) || ErratumPlay;
};
