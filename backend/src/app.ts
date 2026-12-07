import 'reflect-metadata';
import { existsSync, mkdirSync } from 'fs';
import { defaultMetadataStorage } from 'class-transformer/cjs/storage';
import { validationMetadatasToSchemas } from 'class-validator-jsonschema';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import express from 'express';
import helmet from 'helmet';
import hpp from 'hpp';
import morgan from 'morgan';
import passport from 'passport';
import { Strategy, VerifiedCallback } from '@node-saml/passport-saml';
import { useExpressServer, getMetadataArgsStorage } from 'routing-controllers';
import { routingControllersToSpec } from 'routing-controllers-openapi';
import swaggerUi from 'swagger-ui-express';
import {
  NODE_ENV,
  PORT,
  SWAGGER_ENABLED,
  LOG_FORMAT,
  ORIGIN,
  CREDENTIALS,
  SECRET_KEY,
  SAML_CALLBACK_URL,
  SAML_LOGOUT_CALLBACK_URL,
  SAML_SUCCESS_REDIRECT,
  SAML_FAILURE_REDIRECT,
  SESSION_COOKIE_SECURE,
  SAML_LOGOUT_REDIRECT,
  SAML_ENTRY_SSO,
  SAML_ISSUER,
  SAML_IDP_PUBLIC_CERT,
  SAML_PRIVATE_KEY,
  SAML_PUBLIC_KEY,
  BASE_URL_PREFIX,
  MUNICIPALITY_ID,
} from '@config';
import errorMiddleware from '@middlewares/error.middleware';
import { logger, stream } from '@utils/logger';
import authMiddleware from '@middlewares/auth.middleware';
import { auditGlobalAuth } from '@middlewares/global-auth';
import { Ctor } from '@interfaces/global-auth.interface';
import { Profile } from '@interfaces/profile.interface';
import ApiService from '@/services/api.service';
import { HttpException } from '@exceptions/HttpException';
import { join } from 'path';
import { User } from '@interfaces/users.interface';
import { fetchContracts, refreshContracts } from '@/services/access.service';
import { getApiBase } from '@/config/api-config';
import { livenessHandler } from '@/routes/liveness.route';

const apiService = new ApiService();

passport.serializeUser(function (user, done) {
  done(null, user);
});
passport.deserializeUser(function (user, done) {
  done(null, user);
});

const samlStrategy = new Strategy(
  {
    disableRequestedAuthnContext: true,
    identifierFormat: 'urn:oasis:names:tc:SAML:2.0:nameid-format:transient',
    callbackUrl: SAML_CALLBACK_URL,
    entryPoint: SAML_ENTRY_SSO,
    privateKey: SAML_PRIVATE_KEY,
    // Identity Provider's public key
    idpCert: SAML_IDP_PUBLIC_CERT,
    issuer: SAML_ISSUER,
    wantAssertionsSigned: false,
    logoutCallbackUrl: SAML_LOGOUT_CALLBACK_URL,
    acceptedClockSkewMs: -1,
    wantAuthnResponseSigned: false,
    audience: false,
  },
  async function (profile: Profile, done: VerifiedCallback) {
    if (!profile) {
      return done({
        name: 'SAML_MISSING_PROFILE',
        message: 'Missing SAML profile',
      });
    }

    const { givenname: givenName, surname, uid: username, groups } = profile;

    if (!givenName || !surname || !username || !groups) {
      return done({
        name: 'SAML_MISSING_ATTRIBUTES',
        message: 'Missing profile attributes',
      });
    }

    try {
      const userGroups = groups ? groups.toLowerCase().split(',') : [];
      const isSuperAdmin = userGroups.includes('SG_Appl_LOV_InternalAdmin'.toLowerCase());
      const isAdmin = userGroups.includes('SG_Appl_LOV_ExternalAdmin'.toLowerCase());

      if (!isAdmin && !isSuperAdmin) {
        return done({
          name: 'MISSING_SG_GROUPS',
          message: 'Not allowed to enter',
        });
      }

      if (isSuperAdmin) {
        const employee = await apiService.get<any>(
          {
            url: `${getApiBase('employee')}/${MUNICIPALITY_ID}/portalpersondata/personal/${username}`,
          },
          { username: username as string },
        );
        const { personid: personId } = employee.data;

        const findUser: User = {
          guid: personId,
          name: `${givenName} ${surname}`,
          givenName: givenName as string,
          surname: surname,
          username: username as string,
          personId,
          isSuperAdmin,
          isAdmin,
        };
        return done(null, findUser);
      }

      const contracts = await fetchContracts(username as string);

      if (contracts.length <= 0) {
        return done({
          name: 'MISSING_IN_METAADMIN',
          message: 'Missing user in meta admin',
        });
      }

      const { personId, orgId, orgName, retireDate } = contracts[0];

      const findUser: User = {
        guid: personId,
        name: `${givenName} ${surname}`,
        givenName: givenName as string,
        surname: surname,
        username: username as string,
        isSuperAdmin,
        isAdmin,
        orgId,
        orgName,
        retireDate,
        personId,
        contracts,
        contractsFetchedAt: Date.now(),
      };

      done(null, findUser);
    } catch (err) {
      if (err instanceof HttpException && err?.status === 404) {
        // TODO: Handle missing person form Citizen?
      }
      done(err);
    }
  },

  async function (_profile: Profile, done: VerifiedCallback) {
    return done(null, {});
  },
);

class App {
  public app: express.Application;
  public env: string;
  public port: string | number;
  public swaggerEnabled: boolean;

  constructor(
    Controllers: Function[],
    private readonly sessionStore: session.Store,
  ) {
    this.app = express();
    this.env = NODE_ENV || 'development';
    this.port = PORT || 3000;
    this.swaggerEnabled = SWAGGER_ENABLED || false;

    this.initializeDataFolders();

    this.initializeLivenessRoute();
    this.initializeMiddlewares();
    this.initializeRoutes(Controllers);
    if (this.swaggerEnabled) {
      this.initializeSwagger(Controllers);
    }
    this.initializeErrorHandling();
  }

  public listen() {
    return this.app.listen(this.port, () => {
      logger.info(`=================================`);
      logger.info(`======= ENV: ${this.env} =======`);
      logger.info(`🚀 App listening on the port ${this.port}`);
      logger.info(`=================================`);
    });
  }

  public getServer() {
    return this.app;
  }

  /**
   * Registers the liveness probe outside the routing-controllers prefix, so the path stays
   * `/health` whatever BASE_URL_PREFIX is set to, and ahead of the shared middleware chain,
   * so probe traffic is never session-loaded or written to the request log.
   */
  private initializeLivenessRoute() {
    this.app.get('/health', livenessHandler);
  }

  private initializeMiddlewares() {
    this.app.use(morgan(LOG_FORMAT, { stream }));
    this.app.use(hpp());
    this.app.use(helmet());
    this.app.use(compression());
    this.app.use(express.json());
    this.app.use(express.urlencoded({ extended: true }));
    this.app.use(cookieParser());

    this.app.set('trust proxy', 1);

    this.app.use(
      session({
        secret: SECRET_KEY,
        resave: false,
        saveUninitialized: false,
        store: this.sessionStore,
        cookie: {
          httpOnly: true,
          secure: SESSION_COOKIE_SECURE,
          sameSite: 'lax',
        },
      }),
    );

    this.app.use(passport.initialize());
    this.app.use(passport.session());
    passport.use('saml', samlStrategy);

    // Contracts decide which orgs an admin may act within, so they are re-read from metaadmin
    // when stale instead of trusted from login for the whole session.
    this.app.use(async (req, _res, next) => {
      if (!req.isAuthenticated()) return next();

      try {
        await refreshContracts(req.user as User);
        next();
      } catch (error) {
        next(error);
      }
    });

    this.app.get(
      `${BASE_URL_PREFIX}/saml/login`,
      (req, _res, next) => {
        if (req.session.returnTo) {
          req.url = `${req.path}?RelayState=${encodeURIComponent(req.session.returnTo)}`;
        }
        next();
      },
      (req, res, next) => {
        passport.authenticate('saml', {
          failureRedirect: SAML_FAILURE_REDIRECT,
        })(req, res, next);
      },
    );

    this.app.get(`${BASE_URL_PREFIX}/saml/metadata`, (_req, res) => {
      res.type('application/xml');
      const metadata = samlStrategy.generateServiceProviderMetadata(SAML_PUBLIC_KEY, SAML_PUBLIC_KEY);
      res.status(200).send(metadata);
    });

    this.app.get(`${BASE_URL_PREFIX}/saml/logout`, (req, res, next) => {
      samlStrategy.logout(req as any, () => {
        req.logout(err => {
          if (err) {
            return next(err);
          }
          // FIXME: should we redirect here or should client do it?
          res.redirect(SAML_LOGOUT_REDIRECT);
        });
      });
    });

    this.app.get(`${BASE_URL_PREFIX}/saml/logout/callback`, (req, res, next) => {
      // FIXME: is this enough or do we need to do something more?
      req.logout(err => {
        if (err) {
          return next(err);
        }
        // FIXME: should we redirect here or should client do it?
        res.redirect(SAML_LOGOUT_REDIRECT);
      });
    });

    this.app.post(`${BASE_URL_PREFIX}/saml/login/callback`, (req, res, next) => {
      passport.authenticate('saml', (err, user) => {
        if (err) {
          logger.error(`SAML callback error :: name=${err?.name} :: message=${err?.message}`);
          return next(err);
        }
        if (!user) {
          logger.error('SAML callback failed :: no user returned');
          return res.redirect(SAML_FAILURE_REDIRECT);
        }
        req.login(user, loginErr => {
          if (loginErr) {
            logger.error(`SAML req.login error :: ${loginErr?.message ?? loginErr}`);
            return next(loginErr);
          }
          return res.redirect(SAML_SUCCESS_REDIRECT);
        });
      })(req, res, next);
    });
  }

  private initializeRoutes(controllers: Function[]) {
    auditGlobalAuth({ authMiddleware, controllers: controllers as Ctor[], logger });

    useExpressServer(this.app, {
      routePrefix: BASE_URL_PREFIX,
      cors: {
        origin: ORIGIN,
        credentials: CREDENTIALS,
        methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
      },
      controllers: controllers,
      defaultErrorHandler: false,
    });
  }

  private initializeSwagger(controllers: Function[]) {
    const schemas = validationMetadatasToSchemas({
      classTransformerMetadataStorage: defaultMetadataStorage,
      refPointerPrefix: '#/components/schemas/',
    });

    const routingControllersOptions = {
      controllers: controllers,
    };

    const storage = getMetadataArgsStorage();
    const spec = routingControllersToSpec(storage, routingControllersOptions, {
      components: {
        schemas,
        securitySchemes: {
          basicAuth: {
            scheme: 'basic',
            type: 'http',
          },
        },
      },
      info: {
        description: 'Web App Starter',
        title: 'API',
        version: '1.0.0',
      },
    });

    this.app.use(`${BASE_URL_PREFIX}/api-docs`, swaggerUi.serve, swaggerUi.setup(spec));
  }

  private initializeErrorHandling() {
    this.app.use(errorMiddleware);
  }

  private initializeDataFolders() {
    const logsDir: string = join(__dirname, '../data/logs');
    if (!existsSync(logsDir)) {
      mkdirSync(logsDir, { recursive: true });
    }
    const sessionsDir: string = join(__dirname, '../data/sessions');
    if (!existsSync(sessionsDir)) {
      mkdirSync(sessionsDir, { recursive: true });
    }
  }
}

export default App;
