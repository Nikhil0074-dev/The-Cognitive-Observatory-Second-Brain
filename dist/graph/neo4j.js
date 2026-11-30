"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Neo4j = void 0;
const common_1 = require("@nestjs/common");
const neo4j_driver_1 = __importDefault(require("neo4j-driver"));
let Neo4j = class Neo4j {
    constructor() {
        this.driver = neo4j_driver_1.default.driver(process.env.NEO4J_URL || 'bolt://localhost:7687', neo4j_driver_1.default.auth.basic(process.env.NEO4J_USER || 'neo4j', process.env.NEO4J_PASSWORD || 'secondbrain'));
    }
    async run(cypher, params = {}) {
        const s = this.driver.session();
        try {
            const r = await s.run(cypher, params);
            return r.records.map(rec => Object.fromEntries(rec.keys.map(k => { const v = rec.get(k); return [k, neo4j_driver_1.default.isInt(v) ? v.toNumber() : v]; })));
        }
        catch (e) {
            if (['ServiceUnavailable', 'SessionExpired'].includes(e?.code) || /Failed to connect|ECONNREFUSED/.test(String(e?.message)))
                throw new common_1.ServiceUnavailableException('The graph database is unavailable right now'); // 503, not a bare 500
            throw e;
        }
        finally {
            await s.close();
        }
    }
    onModuleDestroy() { return this.driver.close(); }
};
exports.Neo4j = Neo4j;
exports.Neo4j = Neo4j = __decorate([
    (0, common_1.Injectable)()
], Neo4j);
