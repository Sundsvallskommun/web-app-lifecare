import ApiService from '@/services/api.service';
import { HttpException } from '@/exceptions/HttpException';
import { logger } from '@/utils/logger';
import { isRedisReady } from '@/utils/redis';
import { Controller, Get } from 'routing-controllers';
import { OpenAPI } from 'routing-controllers-openapi';
import { Public } from '@/middlewares/global-auth';

@Controller()
export class HealthController {
  private apiService = new ApiService();

  @Public('Full chain health check - polled by infrastructure without a session')
  @Get('/health/up')
  @OpenAPI({ summary: 'Return health check' })
  async up() {
    // Sessions and the API token live in Redis when it is configured, so the pod cannot serve without it.
    if (!isRedisReady()) {
      logger.error('Health check failed: Redis is not ready');
      throw new HttpException(503, 'Health check failed');
    }

    try {
      // Version endpoint of the API gateway itself, resolved against API_BASE_URL.
      await this.apiService.get<unknown>({ url: 'services/Version' });
    } catch {
      // ApiService has already logged the downstream failure.
      throw new HttpException(503, 'Health check failed');
    }

    return { status: 'OK' };
  }
}
