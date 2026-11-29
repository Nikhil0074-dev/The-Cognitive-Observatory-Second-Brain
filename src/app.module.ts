import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { Db } from './db';
import { AuthController, AuthGuard } from './auth/auth';
import { Embedder } from './embeddings/embedder';
import { EmbedQueue } from './embeddings/embed.queue';
import { VectorStore } from './search/vector.store';
import { SearchController, SearchService } from './search/search';
import { GraphController, GraphService } from './graph/graph';
import { Neo4j } from './graph/neo4j';
import { Llm } from './graph/llm';
import { AssistantController, AssistantService, InsightsService } from './assistant/assistant';
import { SyncScheduler } from './ingestion/scheduler';
import { AuditController } from './audit';
import { WorkspacesController } from './workspaces';
import { IngestionService } from './ingestion/ingestion';
import { IngestionController } from './ingestion/controller';
import { Connectors, DriveController, OneNoteController } from './ingestion/connectors';
import { SyncService } from './ingestion/sync';

@Global()
@Module({
  imports: [JwtModule.register({ global: true, secret: process.env.JWT_SECRET || 'dev' })],
  controllers: [AuthController, IngestionController, SearchController, GraphController, AssistantController, AuditController, DriveController, OneNoteController, WorkspacesController],
  providers: [Db, AuthGuard, Embedder, EmbedQueue, VectorStore, SearchService, IngestionService, GraphService, Neo4j, Llm, AssistantService, InsightsService, SyncScheduler, Connectors, SyncService],
})
export class AppModule {}
