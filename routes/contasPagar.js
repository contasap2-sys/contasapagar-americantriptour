const express = require('express');
const { body, query, param, validationResult } = require('express-validator');
const database = require('../database/database');

const router = express.Router();

// Middleware de autenticação
const requireAuth = (req, res, next) => {
    if (!req.session || !req.session.userId) {
        return res.status(401).json({
            error: 'Acesso negado',
            code: 'UNAUTHORIZED'
        });
    }
    next();
};

// Validações para criação/edição de conta a pagar
const contaPagarValidation = [
    body('descricao')
        .trim()
        .isLength({ min: 3, max: 255 })
        .withMessage('Descrição deve ter entre 3 e 255 caracteres'),
    
    body('valor')
        .isFloat({ min: 0.01, max: 999999999.99 })
        .withMessage('Valor deve ser um número positivo até 999.999.999,99'),
    
    body('data_vencimento')
        .isISO8601()
        .withMessage('Data de vencimento deve estar no formato YYYY-MM-DD')
        .custom((value) => {
            const date = new Date(value);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            
            if (date < today) {
                throw new Error('Data de vencimento não pode ser anterior a hoje');
            }
            return true;
        }),
    
    body('categoria_id')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Categoria deve ser um ID válido'),
    
    body('observacoes')
        .optional()
        .trim()
        .isLength({ max: 1000 })
        .withMessage('Observações devem ter no máximo 1000 caracteres'),
    
    body('recorrente')
        .optional()
        .isBoolean()
        .withMessage('Recorrente deve ser verdadeiro ou falso'),
    
    body('tipo_recorrencia')
        .optional()
        .isIn(['mensal', 'bimestral', 'trimestral', 'semestral', 'anual'])
        .withMessage('Tipo de recorrência inválido'),
    
    body('parcelas')
        .optional()
        .isInt({ min: 1, max: 360 })
        .withMessage('Número de parcelas deve ser entre 1 e 360')
];

// Validações para busca/listagem
const listValidation = [
    query('page')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Página deve ser um número positivo'),
    
    query('limit')
        .optional()
        .isInt({ min: 1, max: 100 })
        .withMessage('Limite deve ser entre 1 e 100'),
    
    query('status')
        .optional()
        .isIn(['pendente', 'pago', 'vencido', 'cancelado'])
        .withMessage('Status inválido'),
    
    query('categoria_id')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Categoria deve ser um ID válido'),
    
    query('data_inicio')
        .optional()
        .isISO8601()
        .withMessage('Data de início deve estar no formato YYYY-MM-DD'),
    
    query('data_fim')
        .optional()
        .isISO8601()
        .withMessage('Data de fim deve estar no formato YYYY-MM-DD'),
    
    query('search')
        .optional()
        .trim()
        .isLength({ max: 100 })
        .withMessage('Termo de busca deve ter no máximo 100 caracteres')
];

// Listar contas a pagar
router.get('/', requireAuth, listValidation, async (req, res) => {
    try {
        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'Parâmetros inválidos',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const userId = req.session.userId;
        const {
            page = 1,
            limit = 20,
            status,
            categoria_id,
            data_inicio,
            data_fim,
            search
        } = req.query;

        const offset = (page - 1) * limit;

        // Construir query dinamicamente
        let whereConditions = ['cp.usuario_id = ?'];
        let queryParams = [userId];

        if (status) {
            whereConditions.push('cp.status = ?');
            queryParams.push(status);
        }

        if (categoria_id) {
            whereConditions.push('cp.categoria_id = ?');
            queryParams.push(categoria_id);
        }

        if (data_inicio) {
            whereConditions.push('cp.data_vencimento >= ?');
            queryParams.push(data_inicio);
        }

        if (data_fim) {
            whereConditions.push('cp.data_vencimento <= ?');
            queryParams.push(data_fim);
        }

        if (search) {
            whereConditions.push('(cp.descricao LIKE ? OR cp.observacoes LIKE ?)');
            queryParams.push(`%${search}%`, `%${search}%`);
        }

        const whereClause = whereConditions.join(' AND ');

        // Query principal
        const query = `
            SELECT 
                cp.*,
                c.nome as categoria_nome,
                c.cor as categoria_cor
            FROM contas_pagar cp
            LEFT JOIN categorias c ON cp.categoria_id = c.id
            WHERE ${whereClause}
            ORDER BY cp.data_vencimento ASC, cp.created_at DESC
            LIMIT ? OFFSET ?
        `;

        queryParams.push(parseInt(limit), offset);

        // Query para contar total
        const countQuery = `
            SELECT COUNT(*) as total
            FROM contas_pagar cp
            WHERE ${whereClause}
        `;

        const [contas, countResult] = await Promise.all([
            database.all(query, queryParams),
            database.get(countQuery, queryParams.slice(0, -2)) // Remove limit e offset
        ]);

        const total = countResult.total;
        const totalPages = Math.ceil(total / limit);

        // Calcular resumo financeiro
        const resumoQuery = `
            SELECT 
                status,
                COUNT(*) as quantidade,
                SUM(valor) as total_valor
            FROM contas_pagar
            WHERE usuario_id = ? AND ${whereConditions.slice(1).join(' AND ')}
            GROUP BY status
        `;

        const resumoParams = queryParams.slice(0, -2); // Remove limit e offset
        const resumo = await database.all(resumoQuery, resumoParams);

        res.json({
            success: true,
            data: contas,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit),
                total,
                totalPages,
                hasNext: page < totalPages,
                hasPrev: page > 1
            },
            resumo: resumo.reduce((acc, item) => {
                acc[item.status] = {
                    quantidade: item.quantidade,
                    valor: parseFloat(item.total_valor || 0)
                };
                return acc;
            }, {})
        });

    } catch (error) {
        console.error('❌ Erro ao listar contas a pagar:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Obter conta a pagar por ID
router.get('/:id', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo')
], async (req, res) => {
    try {
        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'ID inválido',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const userId = req.session.userId;
        const { id } = req.params;

        const conta = await database.get(`
            SELECT 
                cp.*,
                c.nome as categoria_nome,
                c.cor as categoria_cor
            FROM contas_pagar cp
            LEFT JOIN categorias c ON cp.categoria_id = c.id
            WHERE cp.id = ? AND cp.usuario_id = ?
        `, [id, userId]);

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a pagar não encontrada',
                code: 'NOT_FOUND'
            });
        }

        res.json({
            success: true,
            data: conta
        });

    } catch (error) {
        console.error('❌ Erro ao buscar conta a pagar:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Criar nova conta a pagar
router.post('/', requireAuth, contaPagarValidation, async (req, res) => {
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

        const userId = req.session.userId;
        const {
            descricao,
            valor,
            data_vencimento,
            categoria_id,
            observacoes,
            recorrente = false,
            tipo_recorrencia,
            parcelas = 1
        } = req.body;

        // Verificar se categoria existe (se fornecida)
        if (categoria_id) {
            const categoria = await database.get(
                'SELECT id FROM categorias WHERE id = ? AND usuario_id = ?',
                [categoria_id, userId]
            );

            if (!categoria) {
                return res.status(400).json({
                    error: 'Categoria não encontrada',
                    code: 'CATEGORY_NOT_FOUND'
                });
            }
        }

        // Validar recorrência
        if (recorrente && !tipo_recorrencia) {
            return res.status(400).json({
                error: 'Tipo de recorrência é obrigatório para contas recorrentes',
                code: 'RECURRENCE_TYPE_REQUIRED'
            });
        }

        const contasParaCriar = [];

        if (recorrente && parcelas > 1) {
            // Criar múltiplas parcelas
            for (let i = 0; i < parcelas; i++) {
                const dataVencimento = new Date(data_vencimento);
                
                switch (tipo_recorrencia) {
                    case 'mensal':
                        dataVencimento.setMonth(dataVencimento.getMonth() + i);
                        break;
                    case 'bimestral':
                        dataVencimento.setMonth(dataVencimento.getMonth() + (i * 2));
                        break;
                    case 'trimestral':
                        dataVencimento.setMonth(dataVencimento.getMonth() + (i * 3));
                        break;
                    case 'semestral':
                        dataVencimento.setMonth(dataVencimento.getMonth() + (i * 6));
                        break;
                    case 'anual':
                        dataVencimento.setFullYear(dataVencimento.getFullYear() + i);
                        break;
                }

                contasParaCriar.push({
                    descricao: `${descricao} (${i + 1}/${parcelas})`,
                    valor,
                    data_vencimento: dataVencimento.toISOString().split('T')[0],
                    categoria_id,
                    observacoes,
                    recorrente: true,
                    tipo_recorrencia,
                    parcela_atual: i + 1,
                    total_parcelas: parcelas
                });
            }
        } else {
            // Criar conta única
            contasParaCriar.push({
                descricao,
                valor,
                data_vencimento,
                categoria_id,
                observacoes,
                recorrente,
                tipo_recorrencia,
                parcela_atual: 1,
                total_parcelas: 1
            });
        }

        // Inserir contas em transação
        const contasCriadas = await database.transaction(async () => {
            const results = [];
            
            for (const conta of contasParaCriar) {
                const result = await database.run(`
                    INSERT INTO contas_pagar (
                        usuario_id, descricao, valor, data_vencimento, categoria_id,
                        observacoes, recorrente, tipo_recorrencia, parcela_atual, total_parcelas
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [
                    userId,
                    conta.descricao,
                    conta.valor,
                    conta.data_vencimento,
                    conta.categoria_id,
                    conta.observacoes,
                    conta.recorrente ? 1 : 0,
                    conta.tipo_recorrencia,
                    conta.parcela_atual,
                    conta.total_parcelas
                ]);

                results.push({ id: result.id, ...conta });

                // Log da criação
                await database.logAudit(
                    userId,
                    'CONTA_PAGAR_CREATED',
                    'contas_pagar',
                    result.id,
                    null,
                    conta,
                    req
                );
            }

            return results;
        });

        res.status(201).json({
            success: true,
            message: `${contasCriadas.length} conta(s) a pagar criada(s) com sucesso`,
            data: contasCriadas
        });

    } catch (error) {
        console.error('❌ Erro ao criar conta a pagar:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Atualizar conta a pagar
router.put('/:id', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo'),
    ...contaPagarValidation
], async (req, res) => {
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

        const userId = req.session.userId;
        const { id } = req.params;
        const {
            descricao,
            valor,
            data_vencimento,
            categoria_id,
            observacoes
        } = req.body;

        // Verificar se conta existe e pertence ao usuário
        const contaExistente = await database.get(
            'SELECT * FROM contas_pagar WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!contaExistente) {
            return res.status(404).json({
                error: 'Conta a pagar não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta já foi paga
        if (contaExistente.status === 'pago') {
            return res.status(400).json({
                error: 'Não é possível editar conta já paga',
                code: 'ACCOUNT_ALREADY_PAID'
            });
        }

        // Verificar categoria (se fornecida)
        if (categoria_id) {
            const categoria = await database.get(
                'SELECT id FROM categorias WHERE id = ? AND usuario_id = ?',
                [categoria_id, userId]
            );

            if (!categoria) {
                return res.status(400).json({
                    error: 'Categoria não encontrada',
                    code: 'CATEGORY_NOT_FOUND'
                });
            }
        }

        // Atualizar conta
        await database.run(`
            UPDATE contas_pagar 
            SET descricao = ?, valor = ?, data_vencimento = ?, categoria_id = ?,
                observacoes = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND usuario_id = ?
        `, [descricao, valor, data_vencimento, categoria_id, observacoes, id, userId]);

        // Log da atualização
        await database.logAudit(
            userId,
            'CONTA_PAGAR_UPDATED',
            'contas_pagar',
            id,
            contaExistente,
            { descricao, valor, data_vencimento, categoria_id, observacoes },
            req
        );

        // Buscar conta atualizada
        const contaAtualizada = await database.get(`
            SELECT 
                cp.*,
                c.nome as categoria_nome,
                c.cor as categoria_cor
            FROM contas_pagar cp
            LEFT JOIN categorias c ON cp.categoria_id = c.id
            WHERE cp.id = ? AND cp.usuario_id = ?
        `, [id, userId]);

        res.json({
            success: true,
            message: 'Conta a pagar atualizada com sucesso',
            data: contaAtualizada
        });

    } catch (error) {
        console.error('❌ Erro ao atualizar conta a pagar:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Marcar conta como paga
router.post('/:id/pagar', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo'),
    body('data_pagamento')
        .optional()
        .isISO8601()
        .withMessage('Data de pagamento deve estar no formato YYYY-MM-DD'),
    body('valor_pago')
        .optional()
        .isFloat({ min: 0.01 })
        .withMessage('Valor pago deve ser positivo'),
    body('observacoes_pagamento')
        .optional()
        .trim()
        .isLength({ max: 500 })
        .withMessage('Observações do pagamento devem ter no máximo 500 caracteres')
], async (req, res) => {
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

        const userId = req.session.userId;
        const { id } = req.params;
        const {
            data_pagamento = new Date().toISOString().split('T')[0],
            valor_pago,
            observacoes_pagamento
        } = req.body;

        // Verificar se conta existe e pertence ao usuário
        const conta = await database.get(
            'SELECT * FROM contas_pagar WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a pagar não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta já foi paga
        if (conta.status === 'pago') {
            return res.status(400).json({
                error: 'Conta já foi paga',
                code: 'ALREADY_PAID'
            });
        }

        const valorFinalPago = valor_pago || conta.valor;

        // Marcar como paga
        await database.run(`
            UPDATE contas_pagar 
            SET status = 'pago', data_pagamento = ?, valor_pago = ?,
                observacoes_pagamento = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND usuario_id = ?
        `, [data_pagamento, valorFinalPago, observacoes_pagamento, id, userId]);

        // Log do pagamento
        await database.logAudit(
            userId,
            'CONTA_PAGAR_PAID',
            'contas_pagar',
            id,
            conta,
            { data_pagamento, valor_pago: valorFinalPago, observacoes_pagamento },
            req
        );

        res.json({
            success: true,
            message: 'Conta marcada como paga com sucesso'
        });

    } catch (error) {
        console.error('❌ Erro ao marcar conta como paga:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Cancelar conta a pagar
router.post('/:id/cancelar', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo'),
    body('motivo_cancelamento')
        .trim()
        .isLength({ min: 3, max: 500 })
        .withMessage('Motivo do cancelamento deve ter entre 3 e 500 caracteres')
], async (req, res) => {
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

        const userId = req.session.userId;
        const { id } = req.params;
        const { motivo_cancelamento } = req.body;

        // Verificar se conta existe e pertence ao usuário
        const conta = await database.get(
            'SELECT * FROM contas_pagar WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a pagar não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta pode ser cancelada
        if (conta.status === 'pago') {
            return res.status(400).json({
                error: 'Não é possível cancelar conta já paga',
                code: 'CANNOT_CANCEL_PAID'
            });
        }

        if (conta.status === 'cancelado') {
            return res.status(400).json({
                error: 'Conta já foi cancelada',
                code: 'ALREADY_CANCELLED'
            });
        }

        // Cancelar conta
        await database.run(`
            UPDATE contas_pagar 
            SET status = 'cancelado', motivo_cancelamento = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND usuario_id = ?
        `, [motivo_cancelamento, id, userId]);

        // Log do cancelamento
        await database.logAudit(
            userId,
            'CONTA_PAGAR_CANCELLED',
            'contas_pagar',
            id,
            conta,
            { motivo_cancelamento },
            req
        );

        res.json({
            success: true,
            message: 'Conta cancelada com sucesso'
        });

    } catch (error) {
        console.error('❌ Erro ao cancelar conta a pagar:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Excluir conta a pagar
router.delete('/:id', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo')
], async (req, res) => {
    try {
        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'ID inválido',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const userId = req.session.userId;
        const { id } = req.params;

        // Verificar se conta existe e pertence ao usuário
        const conta = await database.get(
            'SELECT * FROM contas_pagar WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a pagar não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta pode ser excluída
        if (conta.status === 'pago') {
            return res.status(400).json({
                error: 'Não é possível excluir conta já paga',
                code: 'CANNOT_DELETE_PAID'
            });
        }

        // Excluir conta
        await database.run(
            'DELETE FROM contas_pagar WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        // Log da exclusão
        await database.logAudit(
            userId,
            'CONTA_PAGAR_DELETED',
            'contas_pagar',
            id,
            conta,
            null,
            req
        );

        res.json({
            success: true,
            message: 'Conta a pagar excluída com sucesso'
        });

    } catch (error) {
        console.error('❌ Erro ao excluir conta a pagar:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Relatório de contas a pagar
router.get('/relatorio/resumo', requireAuth, [
    query('ano')
        .optional()
        .isInt({ min: 2000, max: 2100 })
        .withMessage('Ano deve ser entre 2000 e 2100'),
    query('mes')
        .optional()
        .isInt({ min: 1, max: 12 })
        .withMessage('Mês deve ser entre 1 e 12')
], async (req, res) => {
    try {
        // Verificar erros de validação
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({
                error: 'Parâmetros inválidos',
                code: 'VALIDATION_ERROR',
                details: errors.array()
            });
        }

        const userId = req.session.userId;
        const { ano = new Date().getFullYear(), mes } = req.query;

        let whereClause = 'usuario_id = ? AND strftime("%Y", data_vencimento) = ?';
        let queryParams = [userId, ano.toString()];

        if (mes) {
            whereClause += ' AND strftime("%m", data_vencimento) = ?';
            queryParams.push(mes.toString().padStart(2, '0'));
        }

        // Resumo por status
        const resumoPorStatus = await database.all(`
            SELECT 
                status,
                COUNT(*) as quantidade,
                SUM(valor) as total_valor,
                AVG(valor) as valor_medio
            FROM contas_pagar
            WHERE ${whereClause}
            GROUP BY status
        `, queryParams);

        // Resumo por categoria
        const resumoPorCategoria = await database.all(`
            SELECT 
                c.nome as categoria,
                c.cor as categoria_cor,
                COUNT(cp.id) as quantidade,
                SUM(cp.valor) as total_valor
            FROM contas_pagar cp
            LEFT JOIN categorias c ON cp.categoria_id = c.id
            WHERE ${whereClause}
            GROUP BY cp.categoria_id, c.nome, c.cor
            ORDER BY total_valor DESC
        `, queryParams);

        // Contas vencidas
        const contasVencidas = await database.all(`
            SELECT COUNT(*) as quantidade, SUM(valor) as total_valor
            FROM contas_pagar
            WHERE ${whereClause} AND status = 'pendente' AND data_vencimento < date('now')
        `, queryParams);

        // Próximos vencimentos (próximos 7 dias)
        const proximosVencimentos = await database.all(`
            SELECT *
            FROM contas_pagar
            WHERE ${whereClause} AND status = 'pendente' 
            AND data_vencimento BETWEEN date('now') AND date('now', '+7 days')
            ORDER BY data_vencimento ASC
        `, queryParams);

        res.json({
            success: true,
            data: {
                periodo: { ano: parseInt(ano), mes: mes ? parseInt(mes) : null },
                resumo_por_status: resumoPorStatus,
                resumo_por_categoria: resumoPorCategoria,
                contas_vencidas: contasVencidas[0] || { quantidade: 0, total_valor: 0 },
                proximos_vencimentos: proximosVencimentos
            }
        });

    } catch (error) {
        console.error('❌ Erro ao gerar relatório:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

module.exports = router;