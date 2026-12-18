'use strict';

const fs = require('fs');
const path = require('path');
const _ = require('lodash');
const env = process.env;

const acgConfig = env.ACG_CONFIG;

/* eslint-disable max-len*/
/* eslint no-process-env: off */
function parseIntEnv (name, defaultValue) {
    if (typeof name !== 'string') {
        throw new Error(`invalid key ${name}`);
    }

    const value = env[name]; // eslint-disable-line security/detect-object-injection
    if (value === undefined) {
        return defaultValue;
    }

    const parsed = parseInt(value);

    if (isNaN(parsed)) {
        throw new Error(`invalid value ${name}=${value}`);
    }

    return parsed;
}

const config = Config();

function getHostForApp(dependencyEndpoints, appName, deploymentName, envar) {
    // eslint-disable-next-line security/detect-object-injection
    if (appName in dependencyEndpoints && deploymentName in dependencyEndpoints[appName]) {
        let endpoint = dependencyEndpoints[appName][deploymentName];

        // use http is tlsPort param is missing or there's an envar override
        if (_.toLower(env[envar + '_USETLS']) === 'false' || !endpoint.tlsPort) {
            return 'http://' + endpoint.hostname + ':' + endpoint.port + '';
        }

        return 'https://' + endpoint.hostname + ':' + endpoint.tlsPort + '';
    }

    return undefined;
}

function getV2DependencyEndpoint (loadedConfig, app, deployment) {
    // eslint-disable-next-line security/detect-object-injection
    const endpoint = loadedConfig?.dependencyEndpoints?.v2?.[app]?.[deployment];
    if (endpoint && endpoint.uri) {
        return endpoint;
    }

    return undefined;
}

function resolveV2Authenticated (endpoint, name) {
    if (typeof endpoint.authenticated !== 'boolean') {
        throw new Error(`[clowder-v2] ${name} endpoint has a uri but no boolean 'authenticated' field`);
    }

    // in-cluster calls are never authenticated, only the east-west gateway is
    const inCluster = /\.svc(\.cluster\.local)?$/.test(new URL(endpoint.uri).hostname);
    return endpoint.authenticated && !inCluster;
}

function Config() {
    const app_config = (acgConfig) ? new (require('app-common-js').Config)() : null;

    const loadedConfig = app_config ? app_config.LoadedConfig() : '';
    const dependencyEndpoints = app_config ? app_config.DependencyEndpoints() : '';
    const privateDepencencyEndpoints = app_config ? app_config.PrivateDependencyEndpoints() : '';

    const config = {

        /*
        * Server configuration
        */
        env: env.NODE_ENV || 'development',
        namespace: env.NAMESPACE || 'unknown',
        commit: env.OPENSHIFT_BUILD_COMMIT,
        demo: (env.DEMO_MODE === 'true') ? true : false,
        platformHostname: env.PLATFORM_HOSTNAME_URL || 'hostname',
        isMarketplace: (env.MARKETPLACE_CHECK === 'true') ? true : false,

        bodyParserLimit: env.BODY_PARSER_LIMIT || '1mb',

        // by default enabled in non-prod
        validateResponseStrict: env.VALIDATE_RESPONSE_STRICT === undefined ?
            env.NODE_ENV !== 'production' :
            env.VALIDATE_RESPONSE_STRICT === 'true' ? true : false,

        path: {
            prefix: env.PATH_PREFIX || '/api',
            app: env.APP_NAME || 'remediations'
        },

        logging: {
            level: env.LOG_LEVEL || ((env.NODE_ENV === 'test') ? 'error' : 'debug'),
            pretty: (env.NODE_ENV !== 'production'),
            cloudwatch: {
                enabled: env.LOG_CW_ENABLED === 'true',
                level: env.LOG_CW_LEVEL || env.LOG_LEVEL || 'debug',
                options: {
                    prefix: env.LOG_CW_PREFIX || 'remediations-',
                    interval: parseIntEnv('LOG_CW_INTERVAL', 1000) // 1000 ms
                }
            }
        },

        metrics: {
            prefix: env.METRICS_PREFIX || 'remediations_',
            enabled: env.METRICS_ENABLED === 'false' ? false : true,
            summaryMaxAge: parseIntEnv('METRICS_SUMMARY_MAX_AGE', 10 * 60) // 10 mins
        },

        /*
        * Connector configuration
        */

        // general timeout for HTTP invocations of external services
        requestTimeout: parseInt(env.REQUEST_TIMEOUT) || 10000,

        cache: {
            ttl: parseIntEnv('CACHE_TTL', 24 * 60 * 60), // 24 hours
            revalidationInterval: parseIntEnv('CACHE_REVALIDATION_INTERVAL', 10 * 60) // 10 mins
        },

        advisor: {
            impl: env.ADVISOR_IMPL,
            auth: env.ADVISOR_AUTH || '',
            insecure: (env.ADVISOR_INSECURE === 'true') ? true : false,
            revalidationInterval: parseIntEnv('ADVISOR_REVALIDATION_INTERVAL', 60 * 60) // 1 hour
        },

        bop: {
            impl: env.BOP_IMPL,
            insecure: (env.BOP_INSECURE === 'true') ? true : false
        },

        compliance: {
            impl: env.COMPLIANCE_IMPL,
            insecure: (env.COMPLIANCE_INSECURE === 'true') ? true : false,
            revalidationInterval: parseIntEnv('COMPLIANCE_REVALIDATION_INTERVAL', 60 * 60) // 1 hour
        },

        contentServer: {
            impl: env.CONTENT_SERVER_IMPL,
            auth: env.CONTENT_SERVER_AUTH || '',
            insecure: (env.CONTENT_SERVER_INSECURE === 'true') ? true : false,
            revalidationInterval: parseIntEnv('CONTENT_SERVER_REVALIDATION_INTERVAL', 60 * 60) // 1 hour
        },

        dispatcher: {
            impl: env.PLAYBOOK_DISPATCHER_IMPL,
            auth: env.PLAYBOOK_DISPATCHER_AUTH || '',
            insecure: (env.PLAYBOOK_DISPATCHER_INSECURE === 'true') ? true : false,
            pageSize: parseIntEnv('PLAYBOOK_DISPATCHER_PAGE_SIZE', 50),
            revalidationInterval: parseIntEnv('PLAYBOOK_DISPATCHER_REVALIDATION_INTERVAL', 60 * 60) // 1 hour
        },

        inventory: {
            impl: env.INVENTORY_IMPL,
            insecure: (env.INVENTORY_INSECURE === 'true') ? true : false,
            revalidationInterval: parseIntEnv('INVENTORY_REVALIDATION_INTERVAL', 60 * 60), // 1 hour
            pageSize: parseIntEnv('INVENTORY_PAGE_SIZE', 100),
            xjoinHost: env.XJOIN_SEARCH_URL || 'http://localhost:4000/graphql'
        },

        patchman: {
            impl: env.PATCHMAN_IMPL,
            revalidationInterval: parseIntEnv('PATCHMAN_REVALIDATION_INTERVAL', 60 * 60 * 12), // 12 hours
            systemIdBatchSize: parseIntEnv('PATCHMAN_SYSTEM_ID_BATCH_SIZE', 100)
        },

        rbac: {
            impl: env.RBAC_IMPL,
            insecure: (env.RBAC_INSECURE === 'true') ? true : false,
            enforce: env.RBAC_ENFORCE === 'false' ? false : true,
            authenticated: false,
            caCert: null
        },

        kessel: {
            enabled: env.KESSEL_ENABLED?.toLowerCase() === 'true' ? true : false,
            authEnabled: env.KESSEL_AUTH_ENABLED?.toLowerCase() === 'true' ? true : false,
            oidcIssuerUrl: env.KESSEL_AUTH_OIDC_ISSUER,
            clientId: env.KESSEL_AUTH_CLIENT_ID,
            clientSecret: env.KESSEL_AUTH_CLIENT_SECRET,
            url: env.KESSEL_URL || 'localhost:9000',
            insecure: env.KESSEL_INSECURE?.toLowerCase() === 'true' ? true : false,
            principalDomain: env.KESSEL_PRINCIPAL_DOMAIN || 'redhat'
        },

        sources: {
            impl: env.SOURCES_IMPL,
            authenticated: false,
            caCert: null
        },

        ssg: {
            impl: env.SSG_IMPL,
            revalidationInterval: parseIntEnv('SSG_REVALIDATION_INTERVAL', 60 * 60) // 1 hour
        },

        users: {
            impl: env.USERS_IMPL,
            host: env.USERS_HOST || 'https://insights-services-pipeline-insights.ext.paas.redhat.com',
            auth: env.USERS_AUTH || '',
            clientId: env.USERS_CLIENT_ID || 'remediations',
            env: env.USERS_ENV || 'prod',
            testAccount: env.USERS_TEST_ACCOUNT || 'someUsername',
            insecure: (env.USERS_INSECURE === 'true') ? true : false,
            revalidationInterval: parseIntEnv('USERS_REVALIDATION_INTERVAL', 60 * 60 * 12) // 12 hours
        },

        vmaas: {
            impl: env.VMAAS_IMPL,
            revalidationInterval: parseIntEnv('VMAAS_REVALIDATION_INTERVAL', 60 * 60 * 12) // 12 hours
        },

        vulnerabilities: {
            impl: env.VULNERABILITIES_IMPL,
            auth: env.VULNERABILITIES_AUTH || '',
            pageSize: parseIntEnv('VULNERABILITIES_PAGE_SIZE', 100),
            insecure: (env.VULNERABILITIES_INSECURE === 'true') ? true : false
        },

        /*
        * Dependencies
        */
        db: {
            cache: {
                ttl: parseIntEnv('DB_CACHE_TTL', 5 * 60) // 5 minutes
            },
            dialect: 'postgres',
            benchmark: true,
            logging: true,
            pool: {
                min: 5,
                max: 50
            },
            define: {
                charset: 'utf8',
                timestamps: false,
                underscored: true
            },
            dialectOptions: {}
        },

        redis: {
            enabled: env.REDIS_ENABLED === 'true' ? true : false
        },

        featureFlags: {
            enabled: env.FEATURE_FLAGS_ENABLED === 'true' ? true : false,
            impl: env.FEATURE_FLAGS_IMPL,
            host: env.FEATURE_FLAGS_HOST || '',
            token: env.FEATURE_FLAGS_TOKEN || '',
            appName: env.FEATURE_FLAGS_APP_NAME || 'remediations',
            refreshInterval: parseIntEnv('FEATURE_FLAGS_REFRESH_INTERVAL', 15000), // 15 seconds
            metricsInterval: parseIntEnv('FEATURE_FLAGS_METRICS_INTERVAL', 60000) // 60 seconds
        },

        plan_retention: {
            retentionDays: parseIntEnv('PLAN_RETENTION_DAYS', 120), // days of inactivity before plan expiration
            warningDays: parseIntEnv('PLAN_WARNING_DAYS', 30) // days before expiration to show warning
        }
    };

    if (acgConfig) {
        config.logging.cloudwatch.options.aws_access_key_id = loadedConfig.logging.cloudwatch.accessKeyId;
        config.logging.cloudwatch.options.aws_secret_access_key = loadedConfig.logging.cloudwatch.secretAccessKey;
        config.logging.cloudwatch.options.aws_region = loadedConfig.logging.cloudwatch.region || env.LOG_CW_REGION;
        config.logging.cloudwatch.options.group = loadedConfig.logging.cloudwatch.logGroup || env.LOG_CW_GROUP;

        config.advisor.host = getHostForApp(dependencyEndpoints, 'advisor-backend', 'api', 'ADVISOR') || env.ADVISOR_HOST || 'http://insights-advisor-api.advisor-ci.svc.cluster.local:8000';
        config.bop.host = getHostForApp(dependencyEndpoints, 'bop', 'service', 'TENANT_TRANSLATOR') || `http://${env.TENANT_TRANSLATOR_HOST}:${env.TENANT_TRANSLATOR_PORT}` || 'http://gateway.3scale-dev.svc.cluster.local:8892';
        config.compliance.host = getHostForApp(dependencyEndpoints, 'compliance', 'service', 'COMPLIANCE') || env.COMPLIANCE_HOST || 'http://compliance-backend.compliance-ci.svc.cluster.local:3000';
        config.contentServer.host = getHostForApp(dependencyEndpoints, 'advisor-backend', 'api', 'CONTENT_SERVER') || env.CONTENT_SERVER_HOST || 'http://insights-advisor-api.advisor-ci.svc.cluster.local:8000';
        config.dispatcher.host = getHostForApp(dependencyEndpoints, 'playbook-dispatcher', 'api', 'PLAYBOOK_DISPATCHER') || env.PLAYBOOK_DISPATCHER_HOST || 'http://playbook-dispatcher-api.playbook-dispatcher-ci.svc.cluster.local:8000';
        config.inventory.host = getHostForApp(dependencyEndpoints, 'host-inventory', 'service', 'INVENTORY') || env.INVENTORY_HOST || 'http://insights-inventory.platform-ci.svc.cluster.local:8080';
        config.patchman.host = getHostForApp(dependencyEndpoints, 'patchman', 'manager', 'PATCHMAN') || env.PATCHMAN_HOST || 'http://localhost:8080';
        // RBAC — Clowder V2 dependency endpoint (RHCLOUD-51703)
        const rbacV2 = getV2DependencyEndpoint(loadedConfig, 'rbac', 'service');
        if (rbacV2) {
            config.rbac.host = rbacV2.uri;
            config.rbac.authenticated = resolveV2Authenticated(rbacV2, 'rbac/service');
            config.rbac.caCert = rbacV2.ca_certificate || null;
        } else {
            console.warn('[clowder-v2] V2 dependency endpoint for rbac/service not found');
            config.rbac.host = env.RBAC_HOST || 'http://localhost:8080';
        }

        // Sources — Clowder V2 dependency endpoint (RHCLOUD-51703)
        const sourcesV2 = getV2DependencyEndpoint(loadedConfig, 'sources-api', 'svc');
        if (sourcesV2) {
            config.sources.host = sourcesV2.uri;
            config.sources.authenticated = resolveV2Authenticated(sourcesV2, 'sources-api/svc');
            config.sources.caCert = sourcesV2.ca_certificate || null;
        } else {
            console.warn('[clowder-v2] V2 dependency endpoint for sources-api/svc not found');
            config.sources.host = env.SOURCES_HOST || 'http://localhost:8080';
        }

        config.ssg.host = getHostForApp(privateDepencencyEndpoints, 'compliance-ssg', 'service', 'SSG') || env.SSG_HOST || 'http://localhost:8090';
        config.vmaas.host = getHostForApp(dependencyEndpoints, 'vmaas', 'webapp-go', 'VMAAS') || env.VMAAS_HOST || 'https://console.redhat.com';
        config.vulnerabilities.host = getHostForApp(dependencyEndpoints, 'vulnerability-engine', 'manager-service', 'VULNERABILITIES') || env.VULNERABILITIES_HOST || 'https://access.qa.itop.redhat.com';

        config.db.username = loadedConfig.database.adminUsername || env.DB_USERNAME;
        config.db.password = loadedConfig.database.adminPassword || env.DB_PASSWORD;
        config.db.database = loadedConfig.database.name || env.DB_DATABASE;
        config.db.host = loadedConfig.database.hostname || env.DB_HOST;

        if (config.redis.enabled) {
            config.redis.host = loadedConfig.inMemoryDb.hostname;
            config.redis.port = loadedConfig.inMemoryDb.port;
            config.redis.password = loadedConfig.inMemoryDb.password;
            if (config.redis.password !== undefined) {
                // if the password is set -> we're using TLS: https://github.com/luin/ioredis#tls-options
                config.redis.tls = {};
            }
        }

        if (config.featureFlags.enabled && loadedConfig.featureFlags) {
            config.featureFlags.host = `http://${loadedConfig.featureFlags.hostname}:${loadedConfig.featureFlags.port}/api`;
            config.featureFlags.token = loadedConfig.featureFlags.clientAccessToken;
        }

        if (loadedConfig.database.sslMode !== 'disable') {
            config.db.ssl = true;
            config.db.dialectOptions.ssl = {
                ca: loadedConfig.database.rdsCa
            };
        }

        config.port = loadedConfig.publicPort;
    } else {
        config.logging.cloudwatch.options.aws_access_key_id = env.LOG_CW_KEY;
        config.logging.cloudwatch.options.aws_secret_access_key = env.LOG_CW_SECRET;
        config.logging.cloudwatch.options.aws_region = env.LOG_CW_REGION;
        config.logging.cloudwatch.options.group = env.LOG_CW_GROUP || env.NAMESPACE || 'remediations-local';

        config.advisor.host = env.ADVISOR_HOST || 'http://insights-advisor-api.advisor-ci.svc.cluster.local:8000';
        config.bop.host = env.BOP_HOST || 'http://gateway.3scale-dev.svc.cluster.local:8892';
        config.compliance.host = env.COMPLIANCE_HOST || 'http://compliance-backend.compliance-ci.svc.cluster.local:3000';
        config.contentServer.host = env.CONTENT_SERVER_HOST || 'http://insights-advisor-api.advisor-ci.svc.cluster.local:8000';
        config.dispatcher.host = env.PLAYBOOK_DISPATCHER_HOST || 'http://playbook-dispatcher-api.playbook-dispatcher-ci.svc.cluster.local:8000';
        config.inventory.host = env.INVENTORY_HOST || 'http://insights-inventory.platform-ci.svc.cluster.local:8080';
        config.patchman.host = env.PATCHMAN_HOST || 'http://localhost:8080';
        config.rbac.host = env.RBAC_HOST || 'http://localhost:8080';
        config.sources.host = env.SOURCES_HOST || 'http://localhost:8080';
        config.ssg.host = env.SSG_HOST || 'http://localhost:8090';
        config.vmaas.host = env.VMAAS_HOST || 'https://console.redhat.com';
        config.vulnerabilities.host = env.VULNERABILITIES_HOST || 'https://access.qa.itop.redhat.com';

        config.db.username = env.DB_USERNAME || 'postgres_user';
        config.db.password = env.DB_PASSWORD || 'remediations';
        config.db.database = env.DB_DATABASE || 'remediations';
        config.db.host = env.DB_HOST || '127.0.0.1';
        config.db.port = env.DB_PORT || '5432';

        if (config.redis.enabled) {
            config.redis.host = env.REDIS_HOST || 'localhost';
            config.redis.port = parseIntEnv('REDIS_PORT', 6379);
            config.redis.password = env.REDIS_PASSWORD || undefined;
            if (config.redis.password !== undefined) {
                // if the password is set -> we're using TLS: https://github.com/luin/ioredis#tls-options
                config.redis.tls = {};
            }
        }

        if (config.featureFlags.enabled) {
            config.featureFlags.host = env.FEATURE_FLAGS_HOST || 'http://localhost:4242/api';
            config.featureFlags.token = env.FEATURE_FLAGS_TOKEN || '';
        }

        if (env.DB_SSL_ENABLED !== 'false' && env.DB_CA) {
            config.db.ssl = true;
            config.db.dialectOptions.ssl = {
                ca: fs.readFileSync(env.DB_CA) // eslint-disable-line security/detect-non-literal-fs-filename
            };
        }

        config.port = (env.NODE_ENV === 'test') ? 9003 : 9002;
    }

    return config;
}

config.path.base = `${config.path.prefix}/${config.path.app}`;

if (['development', 'production', 'test'].includes(config.env)) {
    if (fs.existsSync(path.join(__dirname, `${config.env}.js`))) { // eslint-disable-line security/detect-non-literal-fs-filename
        _.merge(config, require(`./${config.env}`)); // eslint-disable-line security/detect-non-literal-require
    }
}

module.exports = config;
