# Roadmap de integraciones

Este documento describe las mejoras recomendadas para llevar el proyecto de monitoreo de VPS a un estándar de producción más completo. Las propuestas están orientadas a escalabilidad, seguridad, observabilidad y mantenimiento.

## Estado actual

Implementado:

- Métricas de host nativas desde `/proc` y `statfs`.
- Recolección solo con clientes conectados.
- WebSockets exclusivos y keepalive para proxies.
- Endpoint ligero `/health`.
- Panel Docker Projects bajo demanda.
- Medición manual de almacenamiento por proyecto.
- Dockerfile de producción sin PM2.

Pendiente:

- Autenticación integrada.
- Notificaciones activas.
- Persistencia histórica.
- Pruebas automatizadas.
- CI/CD.

## 1. Seguridad y autenticación

El panel expone información de infraestructura y, si se habilita Docker Projects, también metadatos de contenedores. El control de acceso es prioritario.

- Autenticación con JWT u OAuth.
- Validación del token antes de aceptar conexiones WebSocket.
- Protección del panel con Cloudflare Access, VPN o autenticación en el proxy.
- Integración de Helmet.js para cabeceras HTTP.
- Limitación de tasa en endpoints expuestos.
- Rotación de secretos y separación entre entornos.

## 2. Alertas activas

El sistema actual evalúa umbrales en memoria y muestra alertas en la interfaz. Las siguientes mejoras permiten notificar sin observación pasiva.

- Umbrales configurables por CPU, memoria, disco y red.
- Notificaciones a Slack, Discord o Telegram mediante webhooks.
- Alertas por correo con SendGrid o Nodemailer.
- Historial persistente de alertas.
- Deduplicación y períodos de silencio.

## 3. DevOps y CI/CD

- Pipelines en GitHub Actions o GitLab CI.
- Ejecución de linters y builds en cada pull request.
- Construcción y publicación automatizada de la imagen Docker.
- Análisis de dependencias con `npm audit`.
- Pre-commit hooks con Husky y lint-staged.
- Entorno de staging antes de producción.

## 4. Observabilidad del backend

- Logging estructurado con Pino o Winston.
- Registro del motivo de desconexión de Socket.IO.
- Integración con Sentry para excepciones del backend y del frontend.
- Métricas internas del proceso Node.js.
- Alertas sobre errores de Docker API y del proxy.

## 5. Pruebas automatizadas

- Pruebas unitarias de los cálculos de CPU, memoria y almacenamiento.
- Pruebas del parser de `/proc`.
- Pruebas de la agrupación de proyectos Docker.
- Pruebas end-to-end con Playwright o Cypress.
- Pruebas de carga con múltiples clientes y contenedores.

## 6. Persistencia y multi-host

El panel actual es operativo y en vivo. No sustituye una plataforma de observabilidad histórica.

- Integración con Prometheus y node_exporter.
- Visualización histórica con Grafana.
- Alternativa con Netdata o Zabbix.
- Soporte para múltiples servidores.
- Retención de métricas y consultas por rango de tiempo.

## 7. Contenedores y almacenamiento

- Medición programada de almacenamiento con caché prolongada.
- Soporte para bind mounts mediante un agente en el host.
- Métricas por cgroup y límites de recursos.
- Atribución de imágenes compartidas.
- Alertas de crecimiento de volúmenes.

## Nota

La integración de bases de datos de series temporales se ha mantenido fuera del alcance inicial para conservar una arquitectura simple, sin dependencias externas y basada en memoria y tiempo real.
