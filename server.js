require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const morgan = require('morgan');
const fs = require('fs');

// Importar rotas
const authRoutes = require('./routes/auth');
const dashboardRoutes = require('./routes/dashboard');
const contasPagarRoutes = require('./routes/contasPagar');
const contasReceberRoutes = require('./routes/contasReceber');

const app = express();
const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const MAX_CONCURRENT_USERS = parseInt(process.env.MAX_CONCURRENT_USERS) || 5;

// Criar diretórios necessários se não existirem
const requiredDirs = ['database', 'logs', 'uploads', 'backups'];
requiredDirs.forEach(dir => {
    const dirPath = path.join(__dirname, dir);
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
        console.log(`📁 Diretório criado: ${dir}`);
    }
});

// Configuração de logging
const logStream = fs.createWriteStream(path.join(__dirname, 'logs', 'access.log'), { flags: 'a' });

// Middleware de segurança
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com", "https://fonts.googleapis.com"],
            scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com", "https://cdnjs.cloudflare.com"],
            imgSrc: ["'self'", "data:", "https:"],
            connectSrc: ["'self'"]
        }
    }
}));

// Rate limiting
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: NODE_ENV === 'production' ? 100 : 1000, // limite de requests
    message: {
        error: 'Muitas tentativas. Tente novamente em 15 minutos.',
        code: 'RATE_LIMIT_EXCEEDED'
    },
    standardHeaders: true,
    legacyHeaders: false
});

// Rate limiting específico para login
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: 5, // máximo 5 tentativas de login
    message: {
        error: 'Muitas tentativas de login. Tente novamente em 15 minutos.',
        code: 'LOGIN_RATE_LIMIT_EXCEEDED'
    },
    skipSuccessfulRequests: true
});

// CORS configuração
const corsOptions = {
    origin: process.env.CORS_ORIGIN || (NODE_ENV === 'production' ? false : true),
    credentials: true,
    optionsSuccessStatus: 200
};

// Middlewares
app.use(compression());
app.use(morgan(NODE_ENV === 'production' ? 'combined' : 'dev', { stream: logStream }));
app.use(cors(corsOptions));
app.use(limiter);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Configuração de sessão
app.use(session({
    store: new SQLiteStore({
        db: 'sessions.db',
        dir: path.join(__dirname, 'database'),
        table: 'sessions'
    }),
    secret: process.env.SESSION_SECRET || 'americantrip-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    name: 'sessionId',
    cookie: {
        secure: NODE_ENV === 'production',
        httpOnly: true,
        maxAge: 24 * 60 * 60 * 1000, // 24 horas
        sameSite: NODE_ENV === 'production' ? 'strict' : 'lax'
    },
    rolling: true // Renova o cookie a cada request
}));

// Middleware para controle de usuários simultâneos
const activeUsers = new Set();

app.use((req, res, next) => {
    if (req.session && req.session.userId) {
        activeUsers.add(req.session.userId);
        
        // Limpar usuários inativos periodicamente
        if (activeUsers.size > MAX_CONCURRENT_USERS * 2) {
            activeUsers.clear();
        }
    }
    next();
});

// Middleware de validação de entrada
const validateInput = (req, res, next) => {
    // Sanitizar strings
    const sanitizeString = (str) => {
        if (typeof str !== 'string') return str;
        return str.trim().replace(/[<>]/g, '');
    };

    // Aplicar sanitização recursivamente
    const sanitizeObject = (obj) => {
        if (typeof obj !== 'object' || obj === null) return obj;
        
        for (let key in obj) {
            if (typeof obj[key] === 'string') {
                obj[key] = sanitizeString(obj[key]);
            } else if (typeof obj[key] === 'object') {
                obj[key] = sanitizeObject(obj[key]);
            }
        }
        return obj;
    };

    req.body = sanitizeObject(req.body);
    req.query = sanitizeObject(req.query);
    next();
};

app.use(validateInput);

// Servir arquivos estáticos
app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: NODE_ENV === 'production' ? '1d' : '0',
    etag: true,
    lastModified: true
}));

// Middleware de autenticação
const requireAuth = (req, res, next) => {
    if (!req.session || !req.session.userId) {
        if (req.xhr || req.headers.accept?.indexOf('json') > -1) {
            return res.status(401).json({ 
                error: 'Acesso negado. Faça login primeiro.',
                code: 'UNAUTHORIZED'
            });
        }
        return res.redirect('/');
    }
    
    // Verificar limite de usuários simultâneos
    if (activeUsers.size > MAX_CONCURRENT_USERS && !activeUsers.has(req.session.userId)) {
        req.session.destroy();
        return res.status(429).json({
            error: `Limite de ${MAX_CONCURRENT_USERS} usuários simultâneos atingido.`,
            code: 'MAX_USERS_EXCEEDED'
        });
    }
    
    next();
};

// Rotas da API
app.use('/api/auth', loginLimiter, authRoutes);
app.use('/api/dashboard', requireAuth, dashboardRoutes);
app.use('/api/contas-pagar', requireAuth, contasPagarRoutes);
app.use('/api/contas-receber', requireAuth, contasReceberRoutes);

// Rota principal
app.get('/', (req, res) => {
    if (req.session && req.session.userId) {
        return res.redirect('/dashboard');
    }
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Rota do dashboard
app.get('/dashboard', requireAuth, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Rota de health check
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        version: process.env.npm_package_version || '1.0.0',
        environment: NODE_ENV,
        activeUsers: activeUsers.size,
        maxUsers: MAX_CONCURRENT_USERS
    });
});

// Middleware de tratamento de erros
app.use((err, req, res, next) => {
    console.error('❌ Erro:', err);
    
    // Log do erro
    const errorLog = `${new Date().toISOString()} - ${err.stack}\n`;
    fs.appendFileSync(path.join(__dirname, 'logs', 'error.log'), errorLog);
    
    if (NODE_ENV === 'production') {
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    } else {
        res.status(500).json({
            error: err.message,
            stack: err.stack,
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Rota 404
app.use('*', (req, res) => {
    res.status(404).json({
        error: 'Rota não encontrada',
        code: 'NOT_FOUND',
        path: req.originalUrl
    });
});

// Graceful shutdown
process.on('SIGTERM', () => {
    console.log('🔄 Recebido SIGTERM, encerrando servidor...');
    process.exit(0);
});

process.on('SIGINT', () => {
    console.log('🔄 Recebido SIGINT, encerrando servidor...');
    process.exit(0);
});

// Iniciar servidor
app.listen(PORT, () => {
    console.log('🚀 Sistema Financeiro American Trip');
    console.log(`📡 Servidor rodando na porta ${PORT}`);
    console.log(`🌍 Ambiente: ${NODE_ENV}`);
    console.log(`👥 Máximo de usuários simultâneos: ${MAX_CONCURRENT_USERS}`);
    console.log(`🔗 Acesse: http://localhost:${PORT}`);
    console.log('📊 Credenciais padrão: admin / admin123');
    console.log('=' .repeat(50));
});

module.exports = app;