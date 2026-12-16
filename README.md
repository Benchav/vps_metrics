# VPS Metrics Monitor

Panel de monitoreo en tiempo real para servidores VPS. Recolecta métricas de CPU, memoria, disco y red del host desde `/proc` y `statfs`, y opcionalmente métricas de contenedores Docker agrupadas por proyecto. La interfaz se actualiza mediante Socket.IO.

## Características

- Lectura nativa de métricas de Linux sin subprocesos de shell.
- Muestreo del host cada 5 segundos, solo mientras hay clientes conectados.
- Historial en memoria de 60 segundos.
- Comunicación exclusiva por WebSockets con keepalive configurado para proxies.
- Endpoint ligero `GET /health`.
- Autenticación opcional por contraseña (login por cookie firmada; protege web, API y Socket.IO).
- Notificaciones de alertas por Telegram o webhook genérico (opcional, vía variables de entorno).
- Panel Docker Projects opcional:
  - Agrupación por proyecto de Coolify, proyecto Compose o `Standalone`.
  - CPU, memoria, red, Disk I/O, estado y uptime por contenedor.
  - CPU expresada como porcentaje de un core y como porcentaje del host.
  - Proyectos colapsables con detalle por contenedor.
  - Recolección cada 15 segundos solo con la pestaña visible.
  - Caché de lista, límite de concurrencia y backoff ante errores.
- Medición manual de almacenamiento por proyecto:
  - Se ejecuta únicamente al pulsar el botón.
  - Sin temporizadores ni refresco automático.
  - Incluye capas escribibles y volúmenes Docker.
  - Caché, cooldown, timeout y una sola medición en vuelo.
- Dockerfile basado en Node 24 LTS, sin PM2.

## Arquitectura

| Componente | Tecnología | Responsabilidad |
| --- | --- | --- |
| Frontend | React 19, TypeScript, Vite, Recharts, Socket.IO Client | Interfaz del panel y visualización de métricas |
| Backend | Node.js, Express, TypeScript, Socket.IO | Recolección de host, API de Docker y emisión de datos |
| Shared | TypeScript | Tipos compartidos entre frontend y backend |
| Dockerfile | Node 24 Alpine | Build y ejecución del servidor |

El proyecto no utiliza base de datos. El historial de métricas y las alertas viven en memoria y se pierden al reiniciar el proceso.

## Estructura del proyecto

| Ruta | Descripción |
| --- | --- |
| `backend/src/index.ts` | Punto de entrada, HTTP, Socket.IO y ciclo de vida |
| `backend/src/monitor.ts` | Muestreo de host cada 5 segundos |
| `backend/src/projects.ts` | Suscripción y eventos de Docker Projects |
| `backend/src/services/hardware.service.ts` | Lectura de `/proc` y `statfs` |
| `backend/src/services/docker.service.ts` | Docker Engine API y métricas de contenedores |
| `backend/src/services/alert.engine.ts` | Evaluación de alertas |
| `frontend/src/App.tsx` | Componente principal del panel |
| `frontend/src/hooks/useMetrics.ts` | Métricas de host en vivo |
| `frontend/src/hooks/useProjects.ts` | Suscripción a Docker Projects |
| `frontend/src/hooks/useProjectsStorage.ts` | Medición manual de almacenamiento |
| `frontend/src/components/ProjectsWidget.tsx` | Tabla de proyectos y almacenamiento |
| `frontend/src/lib/socket.ts` | Conexión Socket.IO compartida |
| `packages/shared/index.ts` | Tipos compartidos |
| `Dockerfile` | Imagen de producción |
| `integration.md` | Roadmap de integraciones futuras |

## Requisitos

- Node.js 20 o superior y npm 10 o superior para desarrollo local.
- Linux para el monitoreo nativo del host.
- Docker 20.10 o superior y API 1.41 o superior para Docker Projects.
- Docker y Coolify para el despliegue recomendado.
- Cloudflare Access o autenticación equivalente si el panel se expone a Internet.

## Desarrollo local

Instalación de dependencias:

```bash
npm install
```

Backend:

```bash
cd backend
npm run dev
```

Frontend:

```bash
cd frontend
npm run dev
```

La interfaz queda disponible en `http://localhost:3015` y se conecta al backend en el puerto `3012`.

Docker Projects se desactiva automáticamente si no existe un socket accesible. Para desarrollo local se puede definir `DOCKER_HOST` o montar el socket correspondiente.

## Configuración

Las variables se pueden definir en `.env` para desarrollo o en las variables de entorno de Coolify para producción. El archivo `backend/.env.example` contiene una plantilla.

| Variable | Valor por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `3012` | Puerto HTTP del backend |
| `DOCKER_METRICS_ENABLED` | `auto` | `auto` activa Projects si existe socket o `DOCKER_HOST`; `true` lo fuerza; `false` lo desactiva |
| `DOCKER_HOST` | Socket Unix o named pipe | Endpoint de Docker. Ejemplos: `unix:///var/run/docker.sock`, `tcp://docker-socket-proxy:2375` |
| `PROJECTS_REFRESH_MS` | `15000` | Intervalo de métricas de proyectos mientras la pestaña está visible |
| `PROJECTS_MAX_CONTAINERS` | `30` | Máximo de contenedores incluidos por snapshot |
| `PROJECTS_REQUEST_TIMEOUT_MS` | `2000` | Timeout de las peticiones ligeras a Docker |
| `PROJECTS_LIST_CACHE_MS` | `60000` | Caché de la lista de contenedores |
| `PROJECTS_STORAGE_TIMEOUT_MS` | `60000` | Timeout de la medición manual con `/system/df` |
| `PROJECTS_STORAGE_COOLDOWN_MS` | `10000` | Tiempo mínimo entre mediciones manuales de almacenamiento |

En Linux, el valor por defecto de `DOCKER_HOST` es `unix:///var/run/docker.sock`. En Windows es `npipe:////./pipe/docker_engine`.

`API_KEY` permanece en la plantilla como variable reservada, pero el backend actual no aplica autenticación. Para producción se debe usar Cloudflare Access o una capa de autenticación externa.

## Docker Projects

La pestaña Projects muestra los contenedores Docker del host, agrupados por proyecto. Es opcional y funciona bajo demanda: no consulta Docker si la pestaña no está abierta.

### Activación automática

El modo `auto` detecta el socket estándar de Docker o un `DOCKER_HOST` definido. La forma más simple de activarlo en Coolify es montar el socket:

| Origen en el host | Destino en el contenedor | Modo |
| --- | --- | --- |
| `/var/run/docker.sock` | `/var/run/docker.sock` | Solo lectura |

En Coolify:

1. Abrir la aplicación.
2. Ir a **Configuration > Persistent Storage**.
3. Seleccionar **Add > Host File Mount**.
4. Usar `/var/run/docker.sock` como Host File Path y Destination Path.
5. Guardar y hacer redeploy.

No es necesario definir variables adicionales para el socket estándar. Si se usa un proxy TCP:

```env
DOCKER_METRICS_ENABLED=auto
DOCKER_HOST=tcp://docker-socket-proxy:2375
PROJECTS_REFRESH_MS=15000
PROJECTS_MAX_CONTAINERS=30
```

Para desactivar Docker Projects aunque exista socket:

```env
DOCKER_METRICS_ENABLED=false
```

### Comportamiento

- Solo se consulta Docker mientras la pestaña Projects está visible.
- Si la pestaña se oculta o se cierra, el backend deja de consultar Docker.
- La lista de contenedores se cachea durante 60 segundos.
- Las métricas se actualizan cada 15 segundos.
- Se permiten como máximo cuatro peticiones concurrentes.
- El intervalo de métricas del host, de 5 segundos, no se modifica.
- Los proyectos se muestran colapsados; el detalle por contenedor aparece al expandirlos.
- CPU se muestra como porcentaje de un core y como porcentaje del host.
- La memoria muestra el porcentaje del host o del límite del contenedor.
- Disk I/O muestra `N/A` cuando Docker o cgroup no exponen la métrica.
- La red de proyectos incluye tráfico entre contenedores.

### Almacenamiento manual

La sección Storage usage solo se ejecuta al pulsar **Measure storage**. No se inicia al abrir la pestaña, no forma parte del intervalo de 15 segundos y no se reintenta automáticamente.

La medición utiliza:

- `GET /system/df` para capas de imágenes, contenedores, volúmenes y caché de build.
- `GET /containers/json?all=1` para complementar etiquetas y montajes cuando es necesario.

Características:

- Incluye contenedores detenidos, ya que también ocupan disco.
- Suma capa escribible y volúmenes por proyecto.
- Los volúmenes compartidos se cuentan una vez por proyecto.
- Los bind mounts no se miden para evitar recorridos costosos del host.
- Una sola medición en vuelo.
- Cooldown de 10 segundos para clics repetidos.
- Timeout de 60 segundos.
- El resultado se conserva en memoria hasta la siguiente medición.

### Seguridad del socket

Montar `/var/run/docker.sock` con `:ro` no convierte la API de Docker en solo lectura. El socket permite operaciones de control sobre Docker. Como el modo `auto` se activa al detectarlo, no se debe montar en un panel público sin control de acceso.

En producción se recomienda:

1. Usar un proxy de socket que solo permita:
   - `GET /version`
   - `GET /containers/json`
   - `GET /containers/{id}/stats`
   - `GET /system/df`
2. Configurar `DOCKER_HOST=tcp://docker-socket-proxy:2375`.
3. No publicar el puerto del proxy.
4. Proteger el panel con Cloudflare Access o autenticación equivalente.

## Despliegue en Docker y Coolify

Construcción local de la imagen:

```bash
docker build -t vps-monitor .
```

Ejecución:

```bash
docker run -d \
  --name vps-monitor-instance \
  -p 3012:3012 \
  --restart unless-stopped \
  vps-monitor
```

En Coolify:

1. Usar el `Dockerfile` del repositorio como método de build.
2. Exponer el puerto `3012`.
3. No definir un Start Command con PM2. La imagen inicia con `node backend/dist/index.js`.
4. Configurar el healthcheck HTTP.
5. Configurar el Host File Mount del socket si se usa Docker Projects.

### Healthcheck de Coolify

| Campo | Valor |
| --- | --- |
| Scheme | `http` |
| Host | `127.0.0.1` |
| Port | `3012` |
| Path | `/health` |
| Return code | `200` |
| Interval | `30s` |
| Timeout | `5s` |
| Retries | `3` |
| Start period | `15s` |

El endpoint responde:

```json
{ "status": "ok" }
```

### Cloudflare

El panel usa WebSockets exclusivamente. La conexión debe permitir el upgrade de WebSocket en Cloudflare y en el proxy de Coolify. El servidor mantiene actividad con `pingInterval` de 20 segundos y `pingTimeout` de 10 segundos.

## API y eventos

### HTTP

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/health` | Estado del servidor sin lecturas de sistema |

### Socket.IO

| Evento | Dirección | Descripción |
| --- | --- | --- |
| `metrics` | Servidor a cliente | Métricas del host cada 5 segundos |
| `metrics_history` | Servidor a cliente | Últimas muestras al conectar |
| `projects_subscribe` | Cliente a servidor | Activa métricas de proyectos mientras la pestaña está visible |
| `projects_unsubscribe` | Cliente a servidor | Desactiva la recolección de proyectos |
| `projects_refresh` | Cliente a servidor | Fuerza un refresco de proyectos |
| `projects` | Servidor a cliente | Snapshot de proyectos y contenedores |
| `projects_storage_get` | Cliente a servidor | Recupera la última medición de almacenamiento en caché |
| `projects_storage_refresh` | Cliente a servidor | Ejecuta una medición manual de almacenamiento |
| `projects_storage_status` | Servidor a cliente | Indica si una medición está en curso |
| `projects_storage` | Servidor a cliente | Resultado de la medición de almacenamiento |

## Alcance y precisión

| Métrica | Fuente | Alcance y precisión |
| --- | --- | --- |
| CPU del host | `/proc/stat` | Promedio de 5 segundos. Alta precisión para tendencias operativas |
| Memoria del host | `/proc/meminfo` | `used` calculado como total menos disponible |
| Capacidad de disco | `/proc/mounts` y `statfs` | Filesystems visibles desde el contenedor; porcentaje compatible con `df` |
| Disk I/O del host | `/proc/diskstats` | Excluye particiones, `dm-*` y `md*` para evitar doble conteo |
| Red del host | `/proc/net/dev` | Corresponde al network namespace del contenedor |
| OS | `/etc/os-release` | Distribución de la imagen del contenedor; uptime del kernel host |
| CPU de proyectos | Docker API | Promedio de 15 segundos. Se expresa como porcentaje de un core y del host |
| Memoria de proyectos | Docker API | Suma por proyecto; puede incluir páginas compartidas entre contenedores |
| Red de proyectos | Docker API | Incluye tráfico entre contenedores; no representa solo tráfico externo |
| Disk I/O de proyectos | Docker API | Puede aparecer como `N/A` según el kernel y cgroup |
| Almacenamiento de proyectos | Docker API | Manual. Incluye capas escribibles y volúmenes; bind mounts no medidos |

El panel está diseñado para monitoreo operativo en vivo. No reemplaza una plataforma de métricas históricas, alertas centralizadas o multi-host. Para esos casos se recomienda Prometheus, Netdata o Zabbix.

## Seguridad

- El backend no incluye autenticación integrada.
- `API_KEY` no se valida actualmente. No debe considerarse un mecanismo de seguridad.
- El panel debe protegerse con Cloudflare Access, VPN o autenticación en el proxy.
- No se debe exponer Docker en el puerto `2375` a Internet.
- El socket de Docker permite control del daemon. El montaje directo debe limitarse a entornos confiables.
- El proxy de Docker debe aplicar una allowlist de endpoints de solo lectura.
- Se recomienda revisar las dependencias con `npm audit` antes de una exposición pública.

## Rendimiento

- Las métricas del host solo se recolectan con clientes conectados.
- Docker Projects solo se consulta con la pestaña visible.
- La lista de contenedores tiene caché de 60 segundos.
- La medición de almacenamiento es exclusivamente manual.
- No se utilizan `docker stats`, `ps`, `top` ni subprocesos de shell.
- El historial y las alertas son en memoria.
- El muestreo de host es de 5 segundos y el de proyectos de 15 segundos.

## Solución de problemas

### Projects muestra que Docker metrics are disabled

Verificar:

```bash
docker exec <contenedor> ls -l /var/run/docker.sock
docker exec <contenedor> printenv DOCKER_METRICS_ENABLED DOCKER_HOST
```

Si el socket no existe, agregar el Host File Mount y hacer redeploy. Si `DOCKER_METRICS_ENABLED` es `false`, cambiarlo a `auto` o eliminarlo.

### Storage measurement failed

Verificar que el proxy permita `GET /system/df` y que Docker responda:

```bash
docker system df
```

La medición puede tardar varios segundos. Si el timeout se agota, volver a intentar después del cooldown.

### Disk I/O muestra N/A

Docker o cgroup no están exponiendo `blkio_stats`. Comparar con:

```bash
docker stats --no-stream
```

Si Docker también muestra cero, es una limitación del host y no del panel.

### Desconexiones de WebSocket

Verificar:

- WebSockets habilitados en Cloudflare.
- Timeouts del proxy de Coolify.
- Logs del backend y del proxy.
- Ausencia de reinicios del contenedor.

## Roadmap

El roadmap de integraciones futuras está en [integration.md](./integration.md).

## Autor

Joshua Chavez

[https://joshuachavez.vercel.app](https://joshuachavez.vercel.app)
