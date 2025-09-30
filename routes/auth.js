const express = require('express');
const bcrypt = require('bcrypt');
const { body, validationResult } = require('express-validator');
const database = require('../database/database');

const router = express.Router();

// Validações para login
const loginValidation = [
    body('username')
        .trim()
        .isLength({ min: 3, max: 50 })
        .withMessage('Username deve ter entre 3 e 50 caracteres')
        .matches(/^[a-zA-Z0-9_]+$/)
        .withMessage('Username deve conter apenas letras, números e underscore'),
    
    body('password')
        .isLength({ min: 6, max: 100 })
        .withMessage('Senha deve ter entre 6 e 100 caracteres')
];

// Validações para registro
const registerValidation = [
    body('username')
        .trim()
        .isLength({ min: 3, max: 50 })
        .withMessage('Username deve ter entre 3 e 50 caracteres')
        .matches(/^[a-zA-Z0-9_]+$/)
        .withMessage('Username deve conter apenas letras, números e underscore'),
    
    body('password')
        .isLength({ min: 8, max: 100 })
        .withMessage('Senha deve ter entre 8 e 100 caracteres')
        .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
        .withMessage('Senha deve conter pelo menos: 1 letra minúscula, 1 maiúscula e 1 número'),
    
    body('email')
        .optional()
        .isEmail()
        .normalizeEmail()
        .withMessage('Email deve ter formato válido'),
    
    body('nome_completo')
        .optional()
        .trim()
        .isLength({ max: 100 })
        .withMessage('Nome completo deve ter no máximo 100 caracteres')
];

// Middleware para verificar tentativas de login
const checkLoginAttempts = async (req, res, next) => {
    try {
        const { username } = req.body;
        
        const user = await database.get(
            'SELECT tentativas_login, bloqueado_ate FROM usuarios WHERE username = ?',
            [username]
        );

        if (user) {
            // Verificar se está bloqueado
            if (user.bloqueado_ate && new Date(user.bloqueado_ate) > new Date()) {
                const tempoRestante = Math.ceil((new Date(user.bloqueado_ate) - new Date()) / 1000 / 60);
                return res.status(429).json({
                    error: `Conta bloqueada. Tente novamente em ${tempoRestante} minutos.`,
                    code: 'ACCOUNT_LOCKED',
                    retryAfter: tempoRestante
                });
            }

            // Verificar número de tentativas
            if (user.tentativas_login >= 5) {
                // Bloquear por 15 minutos
                const bloqueadoAte = new Date(Date.now() + 15 * 60 * 1000);
                await database.run(
                    'UPDATE usuarios SET bloqueado_ate = ? WHERE username = ?',
                    [bloqueadoAte.toISOString(), username]
                );

                return res.status(429).json({
                    error: 'Muitas tentativas de login. Conta bloqueada por 15 minutos.',
                    code: 'TOO_MANY_ATTEMPTS',
                    retryAfter: 15
                });
            }
        }

        next();
    } catch (error) {
        console.error('❌ Erro ao verificar tentativas de login:', error);
        next();
    }
};

// Rota de login
router.post('/login', loginValidation, checkLoginAttempts, async (req, res) => {
    try {
        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'Dados inválidos',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const { username, password } = req.body;

        // Buscar usuário
        const user = await database.get(
            'SELECT * FROM usuarios WHERE username = ? AND ativo = 1',
            [username]
        );

        if (!user) {
            // Log da tentativa de login inválida
            await database.logAudit(
                null,
                'LOGIN_FAILED',
                'usuarios',
                null,
                null,
                { username, reason: 'user_not_found' },
                req
            );

            return res.status(401).json({
                error: 'Credenciais inválidas',
                code: 'INVALID_CREDENTIALS'
            });
        }

        // Verificar senha
        const senhaValida = await bcrypt.compare(password, user.password);

        if (!senhaValida) {
            // Incrementar tentativas de login
            await database.run(
                'UPDATE usuarios SET tentativas_login = tentativas_login + 1 WHERE id = ?',
                [user.id]
            );

            // Log da tentativa de login inválida
            await database.logAudit(
                user.id,
                'LOGIN_FAILED',
                'usuarios',
                user.id,
                null,
                { username, reason: 'invalid_password' },
                req
            );

            return res.status(401).json({
                error: 'Credenciais inválidas',
                code: 'INVALID_CREDENTIALS'
            });
        }

        // Login bem-sucedido - resetar tentativas e atualizar último login
        await database.run(
            `UPDATE usuarios 
             SET tentativas_login = 0, bloqueado_ate = NULL, ultimo_login = CURRENT_TIMESTAMP 
             WHERE id = ?`,
            [user.id]
        );

        // Criar sessão
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.nomeCompleto = user.nome_completo;

        // Log do login bem-sucedido
        await database.logAudit(
            user.id,
            'LOGIN_SUCCESS',
            'usuarios',
            user.id,
            null,
            { username },
            req
        );

        res.json({
            success: true,
            message: 'Login realizado com sucesso',
            user: {
                id: user.id,
                username: user.username,
                email: user.email,
                nome_completo: user.nome_completo,
                ultimo_login: user.ultimo_login
            }
        });

    } catch (error) {
        console.error('❌ Erro no login:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Rota de registro (opcional - pode ser desabilitada em produção)
router.post('/register', registerValidation, async (req, res) => {
    try {
        // Verificar se registro está habilitado
        if (process.env.DISABLE_REGISTRATION === 'true') {
            return res.status(403).json({
                error: 'Registro de novos usuários desabilitado',
                code: 'REGISTRATION_DISABLED'
            });
        }

        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'Dados inválidos',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const { username, password, email, nome_completo } = req.body;

        // Verificar se usuário já existe
        const existingUser = await database.get(
            'SELECT id FROM usuarios WHERE username = ? OR email = ?',
            [username, email]
        );

        if (existingUser) {
            return res.status(409).json({
                error: 'Username ou email já existe',
                code: 'USER_EXISTS'
            });
        }

        // Hash da senha
        const hashedPassword = await bcrypt.hash(password, 12);

        // Criar usuário
        const result = await database.run(
            `INSERT INTO usuarios (username, password, email, nome_completo) 
             VALUES (?, ?, ?, ?)`,
            [username, hashedPassword, email || null, nome_completo || null]
        );

        // Log do registro
        await database.logAudit(
            result.id,
            'USER_CREATED',
            'usuarios',
            result.id,
            null,
            { username, email },
            req
        );

        res.status(201).json({
            success: true,
            message: 'Usuário criado com sucesso',
            user: {
                id: result.id,
                username,
                email,
                nome_completo
            }
        });

    } catch (error) {
        console.error('❌ Erro no registro:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Rota de logout
router.post('/logout', (req, res) => {
    try {
        const userId = req.session?.userId;
        const username = req.session?.username;

        // Log do logout
        if (userId) {
            database.logAudit(
                userId,
                'LOGOUT',
                'usuarios',
                userId,
                null,
                { username },
                req
            ).catch(console.error);
        }

        // Destruir sessão
        req.session.destroy((err) => {
            if (err) {
                console.error('❌ Erro ao destruir sessão:', err);
                return res.status(500).json({
                    error: 'Erro ao fazer logout',
                    code: 'LOGOUT_ERROR'
                });
            }

            res.clearCookie('sessionId');
            res.json({
                success: true,
                message: 'Logout realizado com sucesso'
            });
        });

    } catch (error) {
        console.error('❌ Erro no logout:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Rota para verificar status da sessão
router.get('/status', (req, res) => {
    if (req.session && req.session.userId) {
        res.json({
            authenticated: true,
            user: {
                id: req.session.userId,
                username: req.session.username,
                nome_completo: req.session.nomeCompleto
            }
        });
    } else {
        res.json({
            authenticated: false
        });
    }
});

// Rota para alterar senha
router.post('/change-password', [
    body('currentPassword')
        .isLength({ min: 1 })
        .withMessage('Senha atual é obrigatória'),
    
    body('newPassword')
        .isLength({ min: 8, max: 100 })
        .withMessage('Nova senha deve ter entre 8 e 100 caracteres')
        .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
        .withMessage('Nova senha deve conter pelo menos: 1 letra minúscula, 1 maiúscula e 1 número')
], async (req, res) => {
    try {
        // Verificar se está autenticado
        if (!req.session || !req.session.userId) {
            return res.status(401).json({
                error: 'Acesso negado',
                code: 'UNAUTHORIZED'
            });
        }

        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'Dados inválidos',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const { currentPassword, newPassword } = req.body;
        const userId = req.session.userId;

        // Buscar usuário atual
        const user = await database.get(
            'SELECT password FROM usuarios WHERE id = ?',
            [userId]
        );

        if (!user) {
            return res.status(404).json({
                error: 'Usuário não encontrado',
                code: 'USER_NOT_FOUND'
            });
        }

        // Verificar senha atual
        const senhaValida = await bcrypt.compare(currentPassword, user.password);
        if (!senhaValida) {
            return res.status(401).json({
                error: 'Senha atual incorreta',
                code: 'INVALID_CURRENT_PASSWORD'
            });
        }

        // Hash da nova senha
        const hashedNewPassword = await bcrypt.hash(newPassword, 12);

        // Atualizar senha
        await database.run(
            'UPDATE usuarios SET password = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [hashedNewPassword, userId]
        );

        // Log da alteração de senha
        await database.logAudit(
            userId,
            'PASSWORD_CHANGED',
            'usuarios',
            userId,
            null,
            { username: req.session.username },
            req
        );

        res.json({
            success: true,
            message: 'Senha alterada com sucesso'
        });

    } catch (error) {
        console.error('❌ Erro ao alterar senha:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Rota para obter perfil do usuário
router.get('/profile', async (req, res) => {
    try {
        // Verificar se está autenticado
        if (!req.session || !req.session.userId) {
            return res.status(401).json({
                error: 'Acesso negado',
                code: 'UNAUTHORIZED'
            });
        }

        const userId = req.session.userId;

        // Buscar dados do usuário
        const user = await database.get(
            'SELECT id, username, email, nome_completo, ultimo_login, created_at FROM usuarios WHERE id = ?',
            [userId]
        );

        if (!user) {
            return res.status(404).json({
                error: 'Usuário não encontrado',
                code: 'USER_NOT_FOUND'
            });
        }

        res.json({
            success: true,
            user
        });

    } catch (error) {
        console.error('❌ Erro ao buscar perfil:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

module.exports = router;