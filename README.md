# VPS Metrics Monitor
 
Un panel de monitoreo en tiempo real, elegante y de alto rendimiento para rastrear y analizar las métricas vitales de tu servidor Virtual Private Server (VPS), incluyendo el uso de **CPU, Memoria, Disco y Red**. 

Construido con una arquitectura moderna utilizando **Node.js** para la recolección de datos y **React + Vite** para la visualización de la interfaz de usuario, manteniendo la comunicación bidireccional de baja latencia mediante **WebSockets**.

---

## Arquitectura del Sistema

El proyecto está dividido en dos partes principales usando un esquema de monorepositorio con *npm workspaces*:

1. **Frontend (`/frontend`)**: Una SPA (Single Page Application) construida con **React 19**, **TypeScript** y empaquetada con **Vite**. 
   - Utiliza **Socket.io-client** para recibir el flujo continuo de métricas sin necesidad de hacer polling (peticiones HTTP repetitivas).
   - Las gráficas y visualizaciones están renderizadas utilizando **Recharts**.
   - Íconos por cortesía de **Lucide React**.

2. **Backend (`/backend`)**: Un servidor de **Node.js** con **Express** y **TypeScript**.
   - Lee las métricas directamente de `/proc` y `statfs` (sin subprocesos de shell ni `systeminformation`), reduciendo el consumo de CPU y evitando picos periódicos.
   - Solo recolecta métricas mientras hay clientes conectados, mediante un único intervalo global de 5 segundos.
   - Opcionalmente consulta la API de Docker para el panel **Projects**, agrupando contenedores por proyecto de Coolify/Compose. Esa recolección es bajo demanda y está deshabilitada por defecto.
   - Envía los datos recolectados en tiempo real al frontend a través de **Socket.io** usando únicamente WebSockets.
   - Sirve los archivos estáticos generados por la compilación del frontend en entornos de producción.

---

## Estructura del Proyecto

```text
vps_metrics/
│
├── backend/                  # Servidor de Node.js (API y WebSockets)
│   ├── src/
│   │   ├── index.ts          # Punto de entrada del servidor
│   │   ├── monitor.ts        # Ciclo de vida del muestreo (5 s, solo con clientes)
│   │   ├── projects.ts       # Suscripción on-demand al panel Docker
│   │   └── services/
│   │       ├── hardware.service.ts  # Lectura nativa de /proc y statfs
│   │       ├── docker.service.ts    # Docker Engine API (proyectos/contenedores)
│   │       └── alert.engine.ts      # Evaluación de alertas
│   ├── package.json          # Dependencias del backend
│   └── tsconfig.json         # Configuración de TypeScript (Backend)
│
├── frontend/                 # Aplicación React
│   ├── src/
│   │   ├── App.tsx           # Componente principal del Dashboard
│   │   ├── hooks/
│   │   │   ├── useMetrics.ts # Métricas de host en vivo
│   │   │   ├── useProjects.ts # Suscripción on-demand a proyectos Docker
│   │   │   └── useProjectsStorage.ts # Medición manual de almacenamiento
│   │   ├── components/
│   │   │   └── ProjectsWidget.tsx
│   │   └── lib/
│   │       └── socket.ts     # Conexión Socket.IO compartida
│   ├── package.json          # Dependencias del frontend
│   ├── vite.config.ts        # Configuración de compilación de Vite
│   └── tsconfig.json         # Configuración de TypeScript (Frontend)
│
├── Dockerfile                # Receta para contenerización del proyecto completo
├── integration.md            # Roadmap de integraciones empresariales a futuro
└── package.json              # Configuración raíz (Workspaces de NPM)
```

---

## Alcance y Precisión de las Métricas

- **CPU, RAM y Disk I/O**: se leen del kernel del host (`/proc/stat`, `/proc/meminfo`, `/proc/diskstats`). En Docker muestran el host completo, salvo que el entorno use LXCFS.
- **Red**: se lee del network namespace del contenedor (`/proc/net/dev`). No representa el tráfico total del host. Para monitorear la red del host se necesita `network_mode: host` o un exporter ejecutándose en el host.
- **OS**: `distro` y `release` corresponden a la imagen del contenedor (`/etc/os-release`); el uptime sí es el del kernel host.
- **Discos**: se muestran los filesystems visibles dentro del contenedor, con fallback al overlay raíz. El porcentaje usa la misma fórmula que `df` (`used / (used + bavail)`). El I/O excluye particiones, `dm-*` y `md*` para no duplicar operaciones de dispositivos apilados.
- **Frecuencia**: 5 segundos por muestra y 60 segundos de historial en memoria. Es un panel operativo en vivo, no una plataforma de métricas históricas; para retención, alertas y multi-host se recomienda Prometheus/Netdata/Zabbix.

---

## Configuración y Desarrollo Local

### Pre-requisitos
- Node.js (v20 o superior)
- NPM (v10 o superior)

### 1. Instalación de dependencias
El proyecto utiliza npm workspaces. Para instalar tanto las dependencias del root, frontend y backend de una sola vez, ejecuta desde la raíz del proyecto:
```bash
npm install
```

### 2. Entorno de Desarrollo
Dado que son dos servicios separados, necesitas levantar ambos para desarrollo local.

**Terminal 1 (Backend):**
```bash
cd backend
npm run dev
```

**Terminal 2 (Frontend):**
```bash
cd frontend
npm run dev
```
La aplicación frontend por defecto se levantará en `http://localhost:3015/` y tratará de comunicarse con el backend en el puerto `3012`.

---

## Despliegue a Producción (Docker)

La manera recomendada de desplegar este proyecto en un VPS es a través de Docker. Esto asegura que el entorno de ejecución sea idéntico en cualquier máquina.

El proyecto cuenta con un `Dockerfile` basado en **Node 24 LTS** que hace lo siguiente:
1. Copia todo el código e instala las dependencias.
2. Transpila el código TypeScript del backend.
3. Construye los estáticos de React (`dist/`) usando Vite.
4. Inicia el servidor directamente con Node (`node backend/dist/index.js`), sin PM2: Docker y Coolify gestionan el reinicio del contenedor.

### Construir la imagen de Docker
```bash
docker build -t vps-monitor .
```

### Ejecutar el contenedor
```bash
docker run -d \
  --name vps-monitor-instance \
  -p 3012:3012 \
  --restart unless-stopped \
  vps-monitor
```

El servidor expone `GET /health`, que responde `{"status":"ok"}` sin leer métricas del sistema. Configura ese endpoint como Healthcheck en Coolify (`http`, puerto `3012`, path `/health`).

## Panel de Proyectos Docker (opcional)

La pestaña **Projects** muestra CPU, RAM, red, disk I/O y estado de los contenedores
Docker, agrupados por proyecto de Coolify (`coolify.projectName`), por proyecto
Compose (`com.docker.compose.project`) o como `Standalone`.

La forma más simple de activarlo es **montar el socket de Docker** en el
contenedor. El backend lo detecta automáticamente: no hace falta configurar
variables adicionales.

```text
/var/run/docker.sock  →  /var/run/docker.sock  (read-only)
```

Si no hay socket montado, la pestaña queda deshabilitada y **no se hace ninguna
llamada a Docker**. También puedes usar un proxy TCP:

```env
DOCKER_METRICS_ENABLED=auto   # default
DOCKER_HOST=tcp://docker-socket-proxy:2375
PROJECTS_REFRESH_MS=15000
PROJECTS_MAX_CONTAINERS=30
# Opcionales:
# PROJECTS_REQUEST_TIMEOUT_MS=2000
# PROJECTS_LIST_CACHE_MS=60000
```

Para forzar que se apague aunque haya socket:

```env
DOCKER_METRICS_ENABLED=false
```

La recolección es bajo demanda:

- Solo se consulta mientras la pestaña **Projects** está visible.
- Si la pestaña se oculta o se cierra, el backend deja de consultar Docker.
- Lista de contenedores cacheada 60 s; stats cacheados 15 s.
- Máximo 4 peticiones concurrentes y timeout de 2 s.
- No usa `docker stats`, `ps` ni subprocesos.
- El intervalo de métricas generales (5 s) no se ve afectado.
- Los proyectos se muestran colapsados; al expandirlos aparecen sus contenedores.
- CPU se muestra como % de un core y su equivalente del host. RAM muestra el % del host.
- Disk I/O muestra `—` cuando Docker/cgroup no expone esa métrica, en lugar de un falso `0 B/s`.
- El uso de almacenamiento por proyecto es **solo manual**: se mide al pulsar
  “Measure storage”. No se ejecuta en el ciclo de 15 s ni al abrir la pestaña.
  Incluye contenedores detenidos y volúmenes; los bind mounts no se miden.

### Seguridad

Montar `/var/run/docker.sock` con `:ro` **no hace que la API sea de solo lectura**:
el socket permite operaciones de control sobre Docker. Como el modo `auto` se
activa al detectar el socket, no lo montes en un panel público sin protegerlo.
En producción se recomienda:

1. Un proxy de socket que solo permita `GET /version`,
   `GET /containers/json`, `GET /containers/{id}/stats` y `GET /system/df`
   (este último solo se usa al pulsar “Measure storage”).
2. Exponer el dashboard detrás de Cloudflare Access o autenticación equivalente.
3. Configurar `DOCKER_HOST=tcp://docker-socket-proxy:2375` apuntando al proxy
   interno, sin publicar su puerto.

Si no se configura Docker, el resto del dashboard sigue funcionando y la pestaña
muestra un aviso. Esta sección no lista procesos del host: muestra proyectos y
contenedores Docker, que es el nivel correcto para un VPS con Coolify.

## Roadmap y Próximos Pasos

Para una lista completa de cómo escalar este proyecto a un estándar empresarial (incluyendo Notificaciones Push, CI/CD, SSL y Testing), por favor consulta el archivo [integration.md](./integration.md) ubicado en la raíz del proyecto.

---
*Diseñado y desarrollado para control absoluto de infraestructura.*
