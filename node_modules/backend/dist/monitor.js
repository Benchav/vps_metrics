"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getMetricsHistory = getMetricsHistory;
exports.startMonitoring = startMonitoring;
exports.stopMonitoring = stopMonitoring;
const hardware_service_1 = require("./services/hardware.service");
const alert_engine_1 = require("./services/alert.engine");
const INTERVAL_MS = 5000;
const SERVER_VERSION = Date.now().toString();
const MAX_HISTORY = 12; // 12 points x 5 s = 60 s of chart history
// State managers
const alertEngine = new alert_engine_1.AlertEngine(100);
const metricsHistory = [];
let timer = null;
let starting = false;
let collecting = false;
function getMetricsHistory() {
    return metricsHistory;
}
function collectMetrics(io) {
    return __awaiter(this, void 0, void 0, function* () {
        if (collecting)
            return;
        collecting = true;
        try {
            const rawMetrics = yield (0, hardware_service_1.getHardwareMetrics)();
            alertEngine.evaluate(rawMetrics);
            const metrics = Object.assign(Object.assign({ serverVersion: SERVER_VERSION, timestamp: new Date().toISOString() }, rawMetrics), { alerts: alertEngine.getHistory() });
            // Update history buffer
            metricsHistory.push(metrics);
            if (metricsHistory.length > MAX_HISTORY) {
                metricsHistory.shift();
            }
            // Emit only if there is still at least one connected client
            if (io.engine.clientsCount > 0) {
                io.emit('metrics', metrics);
            }
        }
        catch (err) {
            console.error('Error fetching metrics:', err);
        }
        finally {
            collecting = false;
        }
    });
}
function startMonitoring(io) {
    return __awaiter(this, void 0, void 0, function* () {
        if (timer || starting)
            return;
        starting = true;
        try {
            console.log(`[Monitor] Starting hardware sampling every ${INTERVAL_MS} ms...`);
            yield (0, hardware_service_1.primeHardwareSampler)();
            // A client may have connected and disconnected while priming.
            if (io.engine.clientsCount === 0) {
                console.log('[Monitor] No clients connected after sampler prime; not starting.');
                return;
            }
            timer = setInterval(() => {
                void collectMetrics(io);
            }, INTERVAL_MS);
        }
        catch (err) {
            console.error('[Monitor] Failed to start hardware sampling:', err);
        }
        finally {
            starting = false;
        }
    });
}
function stopMonitoring() {
    if (!timer)
        return;
    clearInterval(timer);
    timer = null;
    console.log('[Monitor] Stopped hardware sampling (no connected clients).');
}
