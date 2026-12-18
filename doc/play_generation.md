# Play Generation System Architecture

## Context

This document explains the architecture, flow, and design patterns of the play generation system in the insights-remediations service. The play generation system is responsible for converting remediation issues (from Advisor, Vulnerabilities, Compliance, Patchman, etc.) into executable Ansible playbooks. This is the core functionality of the Remediations API.

## Architecture Overview

The play generation system uses three main design patterns:

1. **Factory Pattern**: Issue-type-specific factories create appropriate Play objects
2. **Template Method Pattern**: Base classes define interfaces, subclasses implement specific behavior
3. **Aggregation Pattern**: Multiple related plays are merged for efficiency

### Class Hierarchies

#### 1. Play Class Hierarchy (`/src/generator/plays/`)

```
Play (abstract base)
├── ResolutionPlay
│   └── ErratumPlay
│       ├── CveErratumPlay
│       ├── AdvisoryErratumPlay
│       └── PackageErratumPlay
├── AggregatedErratumPlay
└── SpecialPlay
```

**Play.js** - Abstract base class
- Constructor: `(id, hosts)`
- Abstract method: `render()` - must be implemented by subclasses
- Methods: `getTemplateParameters()`, `needsReboot()`, `needsDiagnosis()`

**ResolutionPlay.js** - For resolution-based remediation
- Handles Advisor and Compliance (SSG) issues
- Renders using template-based header + resolution body
- Takes: `id`, `hosts`, `resolution`, optional `description`
- Methods: `generateHeader()`, `render()`

**ErratumPlay.js** - Base for package/CVE/erratum remediation
- Extends `ResolutionPlay`
- Defines overridable statics `getIssuePrefix()` (default `''`) and `getAggregateTemplate()` (default package template)
- Adds `ISSUES` (via `getIssuePrefix() + erratum`) and `REQUIRES_REBOOT` template parameters
- Used by Patchman and Vulnerabilities handlers

**CveErratumPlay.js / AdvisoryErratumPlay.js / PackageErratumPlay.js** - `ErratumPlay` subclasses
- One per `issueType` (`cve`, `erratum`, `package` respectively)
- Selected from a resolution's `issueType` via `erratumPlayTypes.forIssueType()` (`src/generator/plays/erratumPlayTypes.js`)
- Each overrides `getIssuePrefix()` (`--cve `, `--advisory `, `''`) and `getAggregateTemplate()` (cves/errata/packages templates);
  `PackageErratumPlay` inherits the base's defaults as-is

**AggregatedErrataPlay.js** - Merged batch operations (exports `AggregatedErratumPlay`)
- Extends `Play`
- Combines multiple plays of the *same* `ErratumPlay` subclass targeting the same hosts
- Picks template/prefix from the subclass (`getAggregateTemplate()`/`getIssuePrefix()`) rather than a field, so plays of
  different issueTypes can no longer be merged together (RHINENG-34014)
- Optimizes playbook by batching updates

**SpecialPlay.js** - System-level operations
- Extends `Play`
- Uses predefined static templates
- Handles: reboot, post-run check-in, compliance report, diagnosis
- Takes: `id`, `hosts`, `template`, optional `extraParameters`

#### 2. Factory Class Hierarchy (`/src/generator/factories/`)

```
Factory (abstract base)
├── AdvisorFactory → ResolutionPlay
├── ComplianceFactory → ResolutionPlay
├── CVEFactory → CveErratumPlay | AdvisoryErratumPlay | PackageErratumPlay
│   └── PatchmanFactory → AdvisoryErratumPlay
├── CSAWFactory → CveErratumPlay OR ResolutionPlay
└── TestFactory → ResolutionPlay
```

**Factory.js** - Abstract base class
- Abstract method: `createPlay()` - must be implemented by subclasses
- Method: `disambiguate()` - resolves multiple resolutions to a single one

**AdvisorFactory.js** - Creates ResolutionPlay for Advisor rules
- Gets resolutions from ContentServer
- Fetches rule details (description)
- Disambiguates multiple resolutions

**CVEFactory.js** - Creates `CveErratumPlay`, `AdvisoryErratumPlay` or `PackageErratumPlay` for CVE/erratum/package issues
- Resolves available resolutions
- Validates resolution exists
- Selects the play subclass via `erratumPlayTypes.forIssueType(resolution.issueType)`
- Creates play with description

**PatchmanFactory.js** - Creates `AdvisoryErratumPlay` for Patchman errata
- Extends CVEFactory (no override)
- Handles RHSA/RHBA/RHEA advisories (`resolution.issueType` is always `erratum` on this path)

**ComplianceFactory.js** - Creates ResolutionPlay for SSG/Compliance rules
- Similar to AdvisorFactory
- Resolves resolutions and fetches rule details

**CSAWFactory.js** - Hybrid factory for Content Security Advisories
- Extends `Factory` directly (not `CVEFactory`, despite the exported class being internally named `CVEFactory` in this file)
- Creates an `ErratumPlay` subclass OR `ResolutionPlay` dynamically, via `erratumPlayTypes.forIssueType()`
- Returns `CveErratumPlay` for erratum resolutions (`resolution.issueType` is always `cve` on this path)
- Returns ResolutionPlay for other resolutions

**TestFactory.js** - Creates ResolutionPlay for test issues
- Simplified process for testing purposes

### Issue Domain Handler Mapping

| Issue Domain    | Issue Type (pattern)         | Issue Handler   | Play Factory      | Resolution Resolver   | Play Type(s)                        |
|-----------------|------------------------------|-----------------|-------------------|-----------------------|--------------------------------------|
| Advisor         | `advisor`                    | AdvisorHandler  | AdvisorFactory    | ContentServerResolver | ResolutionPlay                       |
| Vulnerabilities | `vulnerabilities` (CVE)      | CVEHandler      | CVEFactory        | CVEResolver           | CveErratumPlay*                      |
|                 | `vulnerabilities` (CSAW)     | CSAWHandler     | CSAWFactory       | CSAWResolver          | CveErratumPlay* or ResolutionPlay    |
|                 | `vulnerabilities` (Erratum)  | ErratumHandler  | CVEFactory        | ErratumResolver       | AdvisoryErratumPlay*                 |
| Patch           | `patch-advisory` (RHSA/RHBA) | PatchmanHandler | PatchmanFactory   | PatchmanResolver      | AdvisoryErratumPlay*                 |
|                 | `patch-package` (NEVRA)      | PackageHandler  | CVEFactory        | PackageResolver       | PackageErratumPlay*                  |
| Compliance      | `ssg`                        | SSGHandler      | ComplianceFactory | SSGResolver           | ResolutionPlay                       |
| Test**          | `test`                       | TestHandler     | TestFactory       | TestResolver          | ResolutionPlay                       |

CveErratumPlay, AdvisoryErratumPlay and PackageErratumPlay are `ErratumPlay` subclasses (`src/generator/plays/`), selected from a
resolution's `issueType` via `erratumPlayTypes.forIssueType()` (used by both `CVEFactory` and `CSAWFactory`).

\* Multiple plays of the same ErratumPlay subclass targeting the same hosts may be combined into an AggregatedErratumPlay

\** Test issues can only be accessed through the api

## Overall Flow

### API Endpoints (Entry Points)

#### 1. Direct Play Generation Endpoint
- **Route**: `POST /api/remediations/v1/playbook`
- **File**: `/src/generator/routes.js`
- **Handler**: `generator.controller.generate()`
- **Use case**: Generate playbooks from arbitrary issue/system combinations

#### 2. Remediation Playbook Endpoint
- **Route**: `GET /api/remediations/v1/remediations/:id/playbook`
- **Route**: `POST /api/remediations/v1/remediations/:id/playbook` (when number of systems is large)
- **File**: `/src/remediations/playbook/routes.js`
- **Handler**: `controller.read.playbook()`
- **Use case**: Mechanism for systems to download playbook during a playbook run.  Generates playbooks from indicated remediation plan

### Core Generation Pipeline

The heart of play generation is the `playbookPipeline()` function in `/src/generator/generator.controller.js`. It processes issues through 10 steps:

#### Step 1: Resolve Systems
- Fetch system details from Inventory connector
- Map system IDs to hostnames/ansible_hosts
- Handle strict/non-strict mode for missing systems
- Function: `resolveSystems()`

#### Step 2: Parse Issue Identifiers
- Parse issue IDs into structured format (app, issue, etc)
- File: `/src/util/identifiers.js`

#### Step 3: Create Play Snippets for Each Issue
- Get handler for each issue type (advisor, ssg, vulnerabilities, etc.)
- Handler routes to appropriate factory
- Factory creates resolution and play object
- Output: Array of Play objects

**Generic flow (example: Advisor issues)**:
```
Issue ID (e.g., "advisor|RULE_123")
  ↓
issues.getPlayFactory(id)
  → Returns: AdvisorFactory
  ↓
AdvisorFactory.createPlay({id, resolution, hosts}, strict)
  ↓
In parallel:
  1. Get all available resolutions from ContentServerResolver
     → contentServer.getResolutions(id.issue)
     → Returns: Array of Resolution objects
  2. Get issue details (description)
     → advisor.getRule(id.issue)
  ↓
Disambiguate: Select specific resolution from available ones
  ↓
Create ResolutionPlay object:
  - id, hosts
  - resolution (with template, needsReboot, needsDiagnosis)
  - description from issue details
  ↓
Return ResolutionPlay
```

#### Step 4: Build Canonical Definition
- Store version, auto_reboot, and issue mappings
- Used for playbook reconstruction/archival
- Saved to PlaybookArchive database table

#### Step 5: Aggregate Erratum Plays
- Combine multiple erratum plays targeting same hosts into single play
- Improves playbook efficiency
- File: `/src/generator/erratumPlayAggregator.js`
- Logic: Merges multiple plays with same hosts into `AggregatedErrataPlay` when count > 1

#### Step 6: Add Compliance Report Play
- If any SSG (Compliance) issues present
- Uses `templates.compliance.generateReport`
- Template: `/src/templates/static/compliance/generateReport.yml`

#### Step 7: Add Reboot Play
- If any plays need reboot AND auto_reboot is true
- Two templates: localhost vs remote
- Templates: `/src/templates/static/special/reboot.yml`, `rebootLocalHost.yml`

#### Step 8: Add Post-Run Check-In Play
- Reports back to Insights after execution
- Added to all playbooks (unless localhost + auto_reboot)
- Template: `/src/templates/static/special/postRunCheckIn.yml`

#### Step 9: Add Diagnosis Play
- If any plays need diagnosis capability
- Prepended to start of play list
- Template: `/src/templates/static/special/diagnosis.yml`

#### Step 10: Render YAML & Validate
- `format.render()` joins all plays into YAML
- Adds header with disclaimer and remediation info
- Validates YAML syntax and checks for unreplaced `@@vars@@`
- File: `/src/generator/format.js`

### Template System

#### Template Loading
- All templates loaded at startup from disk
- Location: `/src/templates/static/`
- Directory structure mirrors issue types:
  - `special/` - Special plays (reboot, diagnosis, compliance, etc.)
  - `compliance/` - SSG compliance templates
  - `test/` - Test issue templates
  - `vulnerabilities/` - CVE/vulnerability templates
  - `patchman/` - Patchman update templates

#### Template Class
- **File**: `/src/templates/Template.js`
- Uses Mustache.js for variable substitution
- Custom tag delimiter: `@@` (instead of default `{{}}`)
- Enforces strict mode: throws error if template variable missing
- Example template variable: `@@HOSTS@@` (replaced with comma-separated host list)

#### Template Usage

**Static Templates** (Special Plays):
```javascript
templates.special.reboot.render({HOSTS: 'host1,host2'})
templates.special.diagnosis.render({HOSTS: '...'})
templates.compliance.generateReport.render({HOSTS: '...'})
```

**Resolution Templates** (from connectors):
```javascript
resolution.render({HOSTS: 'host1,host2'})
// Template comes from content server/advisor/etc.
```

### Play Rendering

**ResolutionPlay.render():**
1. `generateHeader()` - Uses `templates.special.headerSimple`
   - Injects description, identifier, version
   - Template: `/src/templates/static/special/headerSimple.yml`
2. `resolution.render({HOSTS: ...})` - Template substitution
3. Concatenate header + body

**SpecialPlay.render():**
- Direct template rendering: `template.render({HOSTS: ..., extraParameters})`

**ErratumPlay.render():**
- Extends ResolutionPlay
- Adds `ISSUES` and `REQUIRES_REBOOT` parameters
- Renders erratum/CVE/package-specific templates

### Response Formatting

#### Header Creation
- Adds YAML document marker: `---`
- Adds disclaimer from: `templates.special.disclaimer`
- If remediation object: adds remediation name, URL, created_by, timestamp

#### Final YAML Assembly
```yaml
---
# Disclaimer comment
# Generated by Red Hat Insights on <timestamp>
# Version: <version>

# If remediation:
# Remediation Name
# URL: https://console.redhat.com/insights/remediations/{id}
# Created by: <user>

---
- name: <Issue 1 Name>
  hosts: @@HOSTS@@
  gather_facts: false
  tasks: [...]

---
- name: <Issue 2 Name>
  hosts: @@HOSTS@@
  gather_facts: false
  tasks: [...]
```

#### Response Sending
**Function**: `generator.send()` in `/src/generator/generator.controller.js`

Steps:
1. Set response headers:
   - Content-Type: text/vnd.yaml
   - ETag: etag(yaml) [weak, removes timestamps/versions]
   - Content-Disposition: attachment;filename="..." [if attachment]
2. ETag Comparison (caching):
   - Remove timestamps from playbook for stable etag
   - If client cache invalid: archive definition and send yaml
   - If client has current version: send 304 Not Modified
3. Archive Definition (if needed):
   - Store in PlaybookArchive database table
   - Saves: username, account_number, tenant_org_id, filename, JSON definition

## Key Files Reference

| Component                | File Path                                                                |
|--------------------------|--------------------------------------------------------------------------|
| **API Endpoints**        | `/src/generator/routes.js`                                               |
|                          | `/src/remediations/playbook/routes.js`                                   |
| **Main Handlers**        | `/src/generator/generator.controller.js`                                 |
|                          | `/src/remediations/controller.read.js`                                   |
| **Core Pipeline**        | `playbookPipeline()` in generator.controller.js                          |
| **System Resolution**    | `resolveSystems()` in generator.controller.js                            |
| **Issue Handlers**       | `/src/issues/*Handler.js` (AdvisorHandler, CVEHandler, etc.)             |
| **Play Factories**       | `/src/generator/factories/*Factory.js`                                   |
| **Resolution Resolvers** | `/src/resolutions/resolvers/*Resolver.js`                                |
| **Play Classes**         | `/src/generator/plays/` (Play.js, ResolutionPlay.js, etc.)               |
| **Template System**      | `/src/templates/Template.js`                                             |
| **Static Templates**     | `/src/templates/static/` (directory tree)                                |
| **YAML Rendering**       | `/src/generator/format.js`                                               |
| **Connectors**           | `/src/connectors/inventory.js`, `/src/connectors/contentServer.js`, etc. |
| **Database**             | `/src/db/models/PlaybookArchive.js`                                      |

## Example Request/Response Flow

### Request (Direct Generation)
```
POST /api/remediations/v1/playbook
Content-Type: application/json

{
  "issues": [
    {
      "id": "advisor|RULE_123",
      "resolution": "fix",
      "systems": ["uuid-1", "uuid-2"]
    },
    {
      "id": "vulnerabilities|CVE-2024-1234",
      "resolution": "fix",
      "systems": ["uuid-1"]
    }
  ],
  "auto_reboot": true
}
```

### Processing Steps
1. Normalize issues
2. Fetch system details from Inventory → `{uuid-1: {hostname: 'prod-01', ...}, uuid-2: {...}}`
3. For each issue:
   - Get handler (Advisor, CVE)
   - Get factory
   - Resolve available resolutions from connector
   - Select specified resolution
   - Create Play object (ResolutionPlay or ErratumPlay)
4. Add special plays (reboot, diagnosis if needed, post-run check-in)
5. Render all plays to YAML
6. Validate YAML syntax
7. Calculate etag

### Response
```
200 OK
Content-Type: text/vnd.yaml
ETag: W/"abc123..."

---
# Disclaimer
# Version: v1.2.3

---
- name: Fix advisor rule RULE_123
  hosts: "prod-01,prod-02"
  gather_facts: false
  tasks:
    - name: Ensure package is installed
      package:
        name: security-package
        state: present

---
- name: Fix CVE-2024-1234
  hosts: "prod-01"
  gather_facts: false
  tasks:
    - name: Update vulnerable package
      package:
        name: vulnerable-pkg
        state: latest

---
- name: Reboot system
  hosts: "prod-01,prod-02"
  gather_facts: false
  tasks:
    - name: Reboot
      reboot:
        reboot_timeout: 300

---
- name: Post run check-in
  hosts: "prod-01,prod-02"
  tasks:
    - name: Check in with Insights
      ...
```

## Design Patterns Summary

1. **Template Method Pattern**: Base classes (Play, Factory) define interfaces (`render()`, `createPlay()`), subclasses implement specific behavior
2. **Factory Pattern**: Issue-type-specific factories create appropriate Play instances
3. **Aggregation**: `erratumPlayAggregator` merges compatible plays for efficiency
4. **Dynamic Play Selection**: CSAWFactory chooses play type at runtime based on resolution type
5. **Specialization**: Each factory/play specialized for specific issue domains (vulnerabilities, compliance, configuration, etc.)

## HTTP Endpoints Called by Play Factories

This section catalogs all HTTP endpoints called by each play factory to gather information for assembling Ansible playbooks. The playbook generation pipeline makes calls to various external services (Advisor, Compliance, VMaaS, Patchman, Vulnerabilities, and Inventory) to fetch issue details, resolutions, and system information.

Environment variables configure the base URLs for these services, and the factories append computed paths to construct the full endpoint URLs.

### System Resolution (All Factories)

**Used by**: All factories (via `resolveSystems()` in `generator.controller.js`)

**Connector**: `inventory`

| Operation | Env Variable | API Path | Dynamic Parts |
|-----------|--------------|----------|---------------|
| Get system details batch | `INVENTORY_HOST` | `/api/inventory/v1/hosts/{comma-separated-ids}?per_page={INVENTORY_PAGE_SIZE}` | `{ids}` = comma-separated system UUIDs<br/>`{INVENTORY_PAGE_SIZE}` = systems per page (default: 100) |

**Example**: `{INVENTORY_HOST}/api/inventory/v1/hosts/uuid1,uuid2,uuid3?per_page=100`

**Default INVENTORY_HOST**: `http://insights-inventory.platform-ci.svc.cluster.local:8080`

### AdvisorFactory Endpoints

**Handler**: AdvisorHandler  
**Resolver**: ContentServerResolver  
**Play Type**: ResolutionPlay

| Operation            | Env Variable | API Path | Dynamic Parts |
|----------------------|--------------|----------|---------------|
| Get resolutions      | `CONTENT_SERVER_HOST` | `/private/playbooks/{id}` | `{id}` = rule identifier |
| Get rule description | `ADVISOR_HOST` | `/insights/v1/rule/{id}` OR `/advisor/v1/rule/{id}` | `{id}` = rule identifier |

**Notes**:
- Path selection depends on `PATH_PREFIX` config (`/api` uses `/insights/v1/`, legacy uses `/advisor/v1/`)
- `CONTENT_SERVER_AUTH` environment variable provides Authorization header if present

### ComplianceFactory Endpoints

**Handler**: SSGHandler  
**Resolver**: SSGResolver  
**Play Type**: ResolutionPlay

#### When `config.ssg.impl !== 'compliance'`

| Operation | Env Variable | API Path | Dynamic Parts |
|-----------|--------------|----------|---------------|
| Get SSG template | `SSG_HOST` | `/playbooks/{platform}/playbooks/{profile}/{rule}.yml` | `{platform}` = rhel7, rhel8, etc.<br/>`{profile}` = pci-dss, standard, ospp, etc.<br/>`{rule}` = rule name |

**Example**: `{SSG_HOST}/playbooks/rhel7/playbooks/pci-dss/file_owner_etc_passwd.yml`

**Default SSG_HOST**: `http://localhost:8090`

#### When `config.ssg.impl === 'compliance'`

| Operation | Env Variable | API Path | Dynamic Parts |
|-----------|--------------|----------|---------------|
| Get SSG templates (batch) | `COMPLIANCE_HOST` | `/compliance/rules/{ids}` (POST) | `{ids}` = comma-separated rule IDs |
| Get security guide ID | `COMPLIANCE_HOST` | `/compliance/v2/security_guides?filter=ref_id={ssgRefId}+AND+version={ssgVersion}` | `{ssgRefId}` = SSG benchmark reference<br/>`{ssgVersion}` = version number |
| Get rule details | `COMPLIANCE_HOST` | `/compliance/v2/security_guides/{ssgId}/rules/{id}` | `{ssgId}` = security guide ID<br/>`{id}` = rule ID (dots replaced with dashes) |

**Notes**:
- Batch call to `/compliance/rules/{ids}` uses POST with comma-separated IDs
- Rule ID transformation: dots (`.`) replaced with dashes (`-`) for Compliance API compatibility

**Default COMPLIANCE_HOST**: `http://compliance-backend.compliance-ci.svc.cluster.local:3000`

### CVEFactory Endpoints

**Handler**: CVEHandler  
**Resolver**: CVEResolver  
**Play Type**: ErratumPlay

| Operation | Env Variable | API Path | Dynamic Parts |
|-----------|--------------|----------|---------------|
| Get CVE details | `VMAAS_HOST` | `/api/vmaas/v3/cves/{id}` | `{id}` = CVE identifier (e.g., CVE-2024-1234) |
| Get erratum details | `VMAAS_HOST` | `/api/vmaas/v3/errata/{id}` | `{id}` = erratum identifier |
| Get package details | `VMAAS_HOST` | `/api/vmaas/v3/packages/{id}` | `{id}` = package identifier |

**Default VMAAS_HOST**: `https://console.redhat.com`

### PatchmanFactory Endpoints

**Handler**: PatchmanHandler  
**Resolver**: PatchmanResolver  
**Play Type**: ErratumPlay

| Operation | Env Variable | API Path | Dynamic Parts |
|-----------|--------------|----------|---------------|
| Get advisory/erratum | `PATCHMAN_HOST` | `/api/patch/v3/advisories/{id}` | `{id}` = advisory ID (e.g., RHSA-2024:1234) |

**Default PATCHMAN_HOST**: `http://localhost:8080`

### CSAWFactory Endpoints

**Handler**: CSAWHandler  
**Resolver**: CSAWResolver  
**Play Type**: ErratumPlay OR ResolutionPlay (dynamic)

| Operation | Env Variable | API Path | Dynamic Parts |
|-----------|--------------|----------|---------------|
| Get CSAW resolutions | `VULNERABILITIES_HOST` | `/api/vulnerability/v1/playbooks/templates/{issue}` | `{issue}` = CSAW identifier |
| Get affected systems | `VULNERABILITIES_HOST` | `/api/vulnerability/v1/cves/{id}/affected_systems/ids?limit={pageSize}` | `{id}` = CVE identifier<br/>`{pageSize}` = systems per page (default: 100) |

**Notes**:
- Falls back to CVEResolver (VMaaS) if no resolutions found
- Affected systems endpoint is paginated (uses `links.next` from response)
- Uses `config.path.prefix` (default: `/api`) prepended to paths

**Default VULNERABILITIES_HOST**: `https://access.qa.itop.redhat.com`

### PackageHandler Endpoints

**Handler**: PackageHandler  
**Resolver**: PackageResolver  
**Play Type**: ErratumPlay

**Endpoints Called**: None - PackageResolver returns hardcoded resolution without HTTP calls

### TestFactory Endpoints

**Handler**: TestHandler  
**Resolver**: TestResolver  
**Play Type**: ResolutionPlay

**Endpoints Called**: None - TestResolver returns mock/test resolutions without HTTP calls

### Summary: All Endpoints by Factory

| Factory | Service | Environment Variable | Endpoint Pattern |
|---------|---------|---------------------|------------------|
| **AdvisorFactory** | Content Server | `CONTENT_SERVER_HOST` | `/private/playbooks/{id}` |
| | Advisor | `ADVISOR_HOST` | `/insights/v1/rule/{id}` |
| **ComplianceFactory** | SSG | `SSG_HOST` | `/playbooks/{platform}/playbooks/{profile}/{rule}.yml` |
| | Compliance | `COMPLIANCE_HOST` | `/compliance/rules/{ids}` (POST) |
| | Compliance | `COMPLIANCE_HOST` | `/compliance/v2/security_guides?filter=...` |
| | Compliance | `COMPLIANCE_HOST` | `/compliance/v2/security_guides/{ssgId}/rules/{id}` |
| **CVEFactory** | VMaaS | `VMAAS_HOST` | `/api/vmaas/v3/cves/{id}` |
| | VMaaS | `VMAAS_HOST` | `/api/vmaas/v3/errata/{id}` |
| **PatchmanFactory** | Patchman | `PATCHMAN_HOST` | `/api/patch/v3/advisories/{id}` |
| **CSAWFactory** | Vulnerabilities | `VULNERABILITIES_HOST` | `/api/vulnerability/v1/playbooks/templates/{issue}` |
| | Vulnerabilities | `VULNERABILITIES_HOST` | `/api/vulnerability/v1/cves/{id}/affected_systems/ids` |
| **PackageHandler** | - | - | No HTTP calls |
| **TestFactory** | - | - | No HTTP calls |
| **All Factories** | Inventory | `INVENTORY_HOST` | `/api/inventory/v1/hosts/{ids}` |

### Configuration Notes

All connectors support `_INSECURE` environment variable flags to disable SSL verification:
- `ADVISOR_INSECURE`
- `COMPLIANCE_INSECURE`
- `CONTENT_SERVER_INSECURE`
- `VMAAS_INSECURE`
- `PATCHMAN_INSECURE`
- `VULNERABILITIES_INSECURE`
- `INVENTORY_INSECURE`
