"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AppModule = void 0;
const common_1 = require("@nestjs/common");
const jwt_1 = require("@nestjs/jwt");
const db_1 = require("./db");
const auth_1 = require("./auth/auth");
const embedder_1 = require("./embeddings/embedder");
const embed_queue_1 = require("./embeddings/embed.queue");
const vector_store_1 = require("./search/vector.store");
const search_1 = require("./search/search");
const graph_1 = require("./graph/graph");
const neo4j_1 = require("./graph/neo4j");
const llm_1 = require("./graph/llm");
const assistant_1 = require("./assistant/assistant");
const scheduler_1 = require("./ingestion/scheduler");
const audit_1 = require("./audit");
const workspaces_1 = require("./workspaces");
const ingestion_1 = require("./ingestion/ingestion");
const controller_1 = require("./ingestion/controller");
const connectors_1 = require("./ingestion/connectors");
const sync_1 = require("./ingestion/sync");
let AppModule = class AppModule {
};
exports.AppModule = AppModule;
exports.AppModule = AppModule = __decorate([
    (0, common_1.Global)(),
    (0, common_1.Module)({
        imports: [jwt_1.JwtModule.register({ global: true, secret: process.env.JWT_SECRET || 'dev' })],
        controllers: [auth_1.AuthController, controller_1.IngestionController, search_1.SearchController, graph_1.GraphController, assistant_1.AssistantController, audit_1.AuditController, connectors_1.DriveController, connectors_1.OneNoteController, workspaces_1.WorkspacesController],
        providers: [db_1.Db, auth_1.AuthGuard, embedder_1.Embedder, embed_queue_1.EmbedQueue, vector_store_1.VectorStore, search_1.SearchService, ingestion_1.IngestionService, graph_1.GraphService, neo4j_1.Neo4j, llm_1.Llm, assistant_1.AssistantService, assistant_1.InsightsService, scheduler_1.SyncScheduler, connectors_1.Connectors, sync_1.SyncService],
    })
], AppModule);
