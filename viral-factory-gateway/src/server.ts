import { buildGatewayApp } from './app.js';

async function start(): Promise<void> {
  const { app, ctx } = await buildGatewayApp();

  const shutdown = async (signal: string) => {
    app.log.info(`Recibida señal ${signal}, cerrando Viral Factory Gateway...`);
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({
    host: ctx.config.host,
    port: ctx.config.port,
  });

  app.log.info(
    `Viral Factory Gateway v1.0.0 escuchando en http://${ctx.config.host}:${ctx.config.port}`
  );
}

start().catch((err) => {
  console.error('[ViralFactoryGateway] Error fatal al iniciar:', err);
  process.exit(1);
});
