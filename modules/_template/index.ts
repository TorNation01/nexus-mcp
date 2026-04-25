import { z } from 'zod';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  greeting: z.string().optional().default('hello'),
});

type Config = z.infer<typeof ConfigSchema>;

const exampleModule: NexusModule<Config> = {
  name: 'example',
  version: '0.1.0',
  description: 'Template module. Copy this directory to start a new module.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'example' });

    server.tool(
      'example.echo',
      'Echo back the input string. Use this to verify the example module is loaded and reachable.',
      {
        message: z.string().describe('Text to echo back to the caller'),
      },
      async (input) => {
        try {
          const message = (input as { message: string }).message;
          log.debug({ message }, 'echo called');
          return ok({ echoed: message, greeting: config.greeting });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

export default exampleModule;
export { exampleModule };
