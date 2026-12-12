# Frontend

Aplicación React con TypeScript y Vite para el panel de monitoreo de VPS. Consume métricas del backend mediante Socket.IO y renderiza las vistas de host, proyectos Docker y almacenamiento.

## Responsabilidades

- Visualización de CPU, memoria, disco, red y alertas del host.
- Panel Docker Projects con agrupación por proyecto.
- Medición manual de almacenamiento.
- Conexión Socket.IO compartida entre los hooks.
- Formato de unidades y presentación de estados.

La lógica de recolección y los cálculos de métricas pertenecen al backend.

## Estructura

| Ruta | Descripción |
| --- | --- |
| `src/App.tsx` | Composición principal del panel y navegación |
| `src/hooks/useMetrics.ts` | Métricas de host y estado de conexión |
| `src/hooks/useProjects.ts` | Suscripción a Docker Projects |
| `src/hooks/useProjectsStorage.ts` | Medición manual de almacenamiento |
| `src/components/ProjectsWidget.tsx` | Tabla de proyectos y almacenamiento |
| `src/components/CpuWidget.tsx` | Vista detallada de CPU |
| `src/components/RamWidget.tsx` | Vista detallada de memoria |
| `src/components/DiskWidget.tsx` | Vista detallada de discos |
| `src/components/NetworkWidget.tsx` | Vista detallada de red |
| `src/components/SidebarNav.tsx` | Navegación lateral |
| `src/lib/socket.ts` | Conexión Socket.IO compartida |
| `src/index.css` | Estilos globales |

## Desarrollo

Desde la raíz del repositorio:

```bash
npm install
npm run dev -w frontend
```

La aplicación queda disponible en `http://localhost:3015`. El backend debe ejecutarse en `http://localhost:3012`.

## Build y lint

```bash
npm run build -w frontend
npm run lint -w frontend
```

En producción, el backend sirve los archivos generados en `frontend/dist`.

## Comunicación

La conexión usa exclusivamente WebSockets. Los eventos y tipos compartidos se definen en `@vps-metrics/shared`.

Eventos principales:

- `metrics` y `metrics_history`.
- `projects`, `projects_subscribe`, `projects_unsubscribe` y `projects_refresh`.
- `projects_storage`, `projects_storage_get`, `projects_storage_refresh` y `projects_storage_status`.

La medición de almacenamiento nunca se solicita automáticamente. Solo se ejecuta cuando el usuario pulsa el botón correspondiente.
