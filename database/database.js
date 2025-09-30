const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');

class Database {
    constructor() {
        this.dbPath = path.join(__dirname, 'sistema_financeiro.db');
        this.db = null;
        this.isInitialized = false;
    }

    // Conectar ao banco de dados
    async connect() {
        return new Promise((resolve, reject) => {
            this.db = new sqlite3.Database(this.dbPath, (err) => {
                if (err) {
                    console.error('❌ Erro ao conectar com o banco:', err.message);
                    reject(err);
                } else {
                    console.log('✅ Conectado ao banco SQLite');
                    // Habilitar foreign keys
                    this.db.run('PRAGMA foreign_keys = ON');
                    // Configurar WAL mode para melhor performance
                    this.db.run('PRAGMA journal_mode = WAL');
                    // Configurar timeout
                    this.db.run('PRAGMA busy_timeout = 30000');
                    resolve();
                }
            });
        });
    }

    // Inicializar banco de dados
    async initialize() {
        if (this.isInitialized) return;

        try {
            await this.connect();
            await this.createTables();
            await this.createDefaultUser();
            await this.createIndexes();
            this.isInitialized = true;
            console.log('🎯 Banco de dados inicializado com sucesso');
        } catch (error) {
            console.error('❌ Erro ao inicializar banco:', error);
            throw error;
        }
    }

    // Criar tabelas
    async createTables() {
        const tables = [
            // Tabela de usuários
            `CREATE TABLE IF NOT EXISTS usuarios (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                username TEXT UNIQUE NOT NULL,
                password TEXT NOT NULL,
                email TEXT UNIQUE,
                nome_completo TEXT,
                ativo BOOLEAN DEFAULT 1,
                ultimo_login DATETIME,
                tentativas_login INTEGER DEFAULT 0,
                bloqueado_ate DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )`,

            // Tabela de contas a pagar
            `CREATE TABLE IF NOT EXISTS contas_pagar (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                descricao TEXT NOT NULL,
                valor DECIMAL(10,2) NOT NULL CHECK(valor > 0),
                data_vencimento DATE NOT NULL,
                data_pagamento DATE,
                status TEXT DEFAULT 'pendente' CHECK(status IN ('pendente', 'pago', 'vencido', 'cancelado')),
                categoria TEXT,
                fornecedor TEXT,
                observacoes TEXT,
                usuario_id INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
            )`,

            // Tabela de contas a receber
            `CREATE TABLE IF NOT EXISTS contas_receber (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                descricao TEXT NOT NULL,
                valor DECIMAL(10,2) NOT NULL CHECK(valor > 0),
                data_vencimento DATE NOT NULL,
                data_recebimento DATE,
                status TEXT DEFAULT 'pendente' CHECK(status IN ('pendente', 'recebido', 'vencido', 'cancelado')),
                categoria TEXT,
                cliente TEXT,
                observacoes TEXT,
                usuario_id INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
            )`,

            // Tabela de categorias
            `CREATE TABLE IF NOT EXISTS categorias (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                nome TEXT NOT NULL,
                tipo TEXT NOT NULL CHECK(tipo IN ('pagar', 'receber')),
                cor TEXT DEFAULT '#007bff',
                ativo BOOLEAN DEFAULT 1,
                usuario_id INTEGER NOT NULL,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE CASCADE
            )`,

            // Tabela de logs de auditoria
            `CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                usuario_id INTEGER,
                acao TEXT NOT NULL,
                tabela TEXT NOT NULL,
                registro_id INTEGER,
                dados_antigos TEXT,
                dados_novos TEXT,
                ip_address TEXT,
                user_agent TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (usuario_id) REFERENCES usuarios (id) ON DELETE SET NULL
            )`
        ];

        for (const table of tables) {
            await this.run(table);
        }
    }

    // Criar índices para melhor performance
    async createIndexes() {
        const indexes = [
            'CREATE INDEX IF NOT EXISTS idx_usuarios_username ON usuarios(username)',
            'CREATE INDEX IF NOT EXISTS idx_usuarios_email ON usuarios(email)',
            'CREATE INDEX IF NOT EXISTS idx_contas_pagar_usuario ON contas_pagar(usuario_id)',
            'CREATE INDEX IF NOT EXISTS idx_contas_pagar_status ON contas_pagar(status)',
            'CREATE INDEX IF NOT EXISTS idx_contas_pagar_vencimento ON contas_pagar(data_vencimento)',
            'CREATE INDEX IF NOT EXISTS idx_contas_receber_usuario ON contas_receber(usuario_id)',
            'CREATE INDEX IF NOT EXISTS idx_contas_receber_status ON contas_receber(status)',
            'CREATE INDEX IF NOT EXISTS idx_contas_receber_vencimento ON contas_receber(data_vencimento)',
            'CREATE INDEX IF NOT EXISTS idx_categorias_usuario ON categorias(usuario_id)',
            'CREATE INDEX IF NOT EXISTS idx_audit_logs_usuario ON audit_logs(usuario_id)',
            'CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at)'
        ];

        for (const index of indexes) {
            await this.run(index);
        }
    }

    // Criar usuário padrão
    async createDefaultUser() {
        try {
            const existingUser = await this.get('SELECT id FROM usuarios WHERE username = ?', ['admin']);
            
            if (!existingUser) {
                const hashedPassword = await bcrypt.hash('admin123', 12);
                await this.run(
                    `INSERT INTO usuarios (username, password, email, nome_completo) 
                     VALUES (?, ?, ?, ?)`,
                    ['admin', hashedPassword, 'admin@americantrip.com', 'Administrador']
                );
                console.log('👤 Usuário padrão criado: admin / admin123');
            }
        } catch (error) {
            console.error('❌ Erro ao criar usuário padrão:', error);
        }
    }

    // Executar query (Promise wrapper)
    run(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.run(sql, params, function(err) {
                if (err) {
                    console.error('❌ Erro SQL:', err.message);
                    console.error('📝 Query:', sql);
                    console.error('📊 Params:', params);
                    reject(err);
                } else {
                    resolve({ id: this.lastID, changes: this.changes });
                }
            });
        });
    }

    // Buscar um registro
    get(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.get(sql, params, (err, row) => {
                if (err) {
                    console.error('❌ Erro SQL:', err.message);
                    console.error('📝 Query:', sql);
                    console.error('📊 Params:', params);
                    reject(err);
                } else {
                    resolve(row);
                }
            });
        });
    }

    // Buscar múltiplos registros
    all(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) {
                    console.error('❌ Erro SQL:', err.message);
                    console.error('📝 Query:', sql);
                    console.error('📊 Params:', params);
                    reject(err);
                } else {
                    resolve(rows || []);
                }
            });
        });
    }

    // Executar transação
    async transaction(callback) {
        return new Promise(async (resolve, reject) => {
            try {
                await this.run('BEGIN TRANSACTION');
                const result = await callback(this);
                await this.run('COMMIT');
                resolve(result);
            } catch (error) {
                await this.run('ROLLBACK');
                reject(error);
            }
        });
    }

    // Log de auditoria
    async logAudit(userId, acao, tabela, registroId, dadosAntigos = null, dadosNovos = null, req = null) {
        try {
            const ipAddress = req ? (req.ip || req.connection.remoteAddress) : null;
            const userAgent = req ? req.get('User-Agent') : null;

            await this.run(
                `INSERT INTO audit_logs (usuario_id, acao, tabela, registro_id, dados_antigos, dados_novos, ip_address, user_agent)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    userId,
                    acao,
                    tabela,
                    registroId,
                    dadosAntigos ? JSON.stringify(dadosAntigos) : null,
                    dadosNovos ? JSON.stringify(dadosNovos) : null,
                    ipAddress,
                    userAgent
                ]
            );
        } catch (error) {
            console.error('❌ Erro ao registrar log de auditoria:', error);
        }
    }

    // Atualizar status de contas vencidas
    async updateOverdueAccounts() {
        try {
            const today = new Date().toISOString().split('T')[0];
            
            // Atualizar contas a pagar vencidas
            await this.run(
                `UPDATE contas_pagar 
                 SET status = 'vencido', updated_at = CURRENT_TIMESTAMP 
                 WHERE data_vencimento < ? AND status = 'pendente'`,
                [today]
            );

            // Atualizar contas a receber vencidas
            await this.run(
                `UPDATE contas_receber 
                 SET status = 'vencido', updated_at = CURRENT_TIMESTAMP 
                 WHERE data_vencimento < ? AND status = 'pendente'`,
                [today]
            );
        } catch (error) {
            console.error('❌ Erro ao atualizar contas vencidas:', error);
        }
    }

    // Backup do banco de dados
    async backup() {
        try {
            const backupDir = path.join(__dirname, '..', 'backups');
            if (!fs.existsSync(backupDir)) {
                fs.mkdirSync(backupDir, { recursive: true });
            }

            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const backupPath = path.join(backupDir, `backup_${timestamp}.db`);
            
            await fs.promises.copyFile(this.dbPath, backupPath);
            console.log(`💾 Backup criado: ${backupPath}`);
            
            return backupPath;
        } catch (error) {
            console.error('❌ Erro ao criar backup:', error);
            throw error;
        }
    }

    // Fechar conexão
    close() {
        return new Promise((resolve) => {
            if (this.db) {
                this.db.close((err) => {
                    if (err) {
                        console.error('❌ Erro ao fechar banco:', err.message);
                    } else {
                        console.log('🔒 Conexão com banco fechada');
                    }
                    resolve();
                });
            } else {
                resolve();
            }
        });
    }

    // Verificar saúde do banco
    async healthCheck() {
        try {
            await this.get('SELECT 1');
            return { status: 'ok', message: 'Banco de dados funcionando' };
        } catch (error) {
            return { status: 'error', message: error.message };
        }
    }
}

// Instância singleton
const database = new Database();

// Inicializar automaticamente
database.initialize().catch(console.error);

// Atualizar contas vencidas a cada hora
setInterval(() => {
    database.updateOverdueAccounts().catch(console.error);
}, 60 * 60 * 1000);

// Backup automático diário (apenas em produção)
if (process.env.NODE_ENV === 'production') {
    setInterval(() => {
        database.backup().catch(console.error);
    }, 24 * 60 * 60 * 1000);
}

module.exports = database;