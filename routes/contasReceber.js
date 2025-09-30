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

// Validações para criação/edição de conta a receber
const contaReceberValidation = [
    body('descricao')
        .trim()
        .isLength({ min: 3, max: 255 })
        .withMessage('Descrição deve ter entre 3 e 255 caracteres'),
    
    body('valor')
        .isFloat({ min: 0.01, max: 999999999.99 })
        .withMessage('Valor deve ser um número positivo até 999.999.999,99'),
    
    body('data_vencimento')
        .isISO8601()
        .withMessage('Data de vencimento deve estar no formato YYYY-MM-DD'),
    
    body('categoria_id')
        .optional()
        .isInt({ min: 1 })
        .withMessage('Categoria deve ser um ID válido'),
    
    body('cliente')
        .optional()
        .trim()
        .isLength({ max: 255 })
        .withMessage('Nome do cliente deve ter no máximo 255 caracteres'),
    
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
        .isIn(['pendente', 'recebido', 'vencido', 'cancelado'])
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

// Listar contas a receber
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
        let whereConditions = ['cr.usuario_id = ?'];
        let queryParams = [userId];

        if (status) {
            whereConditions.push('cr.status = ?');
            queryParams.push(status);
        }

        if (categoria_id) {
            whereConditions.push('cr.categoria_id = ?');
            queryParams.push(categoria_id);
        }

        if (data_inicio) {
            whereConditions.push('cr.data_vencimento >= ?');
            queryParams.push(data_inicio);
        }

        if (data_fim) {
            whereConditions.push('cr.data_vencimento <= ?');
            queryParams.push(data_fim);
        }

        if (search) {
            whereConditions.push('(cr.descricao LIKE ? OR cr.cliente LIKE ? OR cr.observacoes LIKE ?)');
            queryParams.push(`%${search}%`, `%${search}%`, `%${search}%`);
        }

        const whereClause = whereConditions.join(' AND ');

        // Query principal
        const query = `
            SELECT 
                cr.*,
                c.nome as categoria_nome,
                c.cor as categoria_cor
            FROM contas_receber cr
            LEFT JOIN categorias c ON cr.categoria_id = c.id
            WHERE ${whereClause}
            ORDER BY cr.data_vencimento ASC, cr.created_at DESC
            LIMIT ? OFFSET ?
        `;

        queryParams.push(parseInt(limit), offset);

        // Query para contar total
        const countQuery = `
            SELECT COUNT(*) as total
            FROM contas_receber cr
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
            FROM contas_receber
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
        console.error('❌ Erro ao listar contas a receber:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Obter conta a receber por ID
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
                cr.*,
                c.nome as categoria_nome,
                c.cor as categoria_cor
            FROM contas_receber cr
            LEFT JOIN categorias c ON cr.categoria_id = c.id
            WHERE cr.id = ? AND cr.usuario_id = ?
        `, [id, userId]);

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a receber não encontrada',
                code: 'NOT_FOUND'
            });
        }

        res.json({
            success: true,
            data: conta
        });

    } catch (error) {
        console.error('❌ Erro ao buscar conta a receber:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Criar nova conta a receber
router.post('/', requireAuth, contaReceberValidation, async (req, res) => {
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
            cliente,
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
                    cliente,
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
                cliente,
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
                    INSERT INTO contas_receber (
                        usuario_id, descricao, valor, data_vencimento, categoria_id,
                        cliente, observacoes, recorrente, tipo_recorrencia, parcela_atual, total_parcelas
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `, [
                    userId,
                    conta.descricao,
                    conta.valor,
                    conta.data_vencimento,
                    conta.categoria_id,
                    conta.cliente,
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
                    'CONTA_RECEBER_CREATED',
                    'contas_receber',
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
            message: `${contasCriadas.length} conta(s) a receber criada(s) com sucesso`,
            data: contasCriadas
        });

    } catch (error) {
        console.error('❌ Erro ao criar conta a receber:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Atualizar conta a receber
router.put('/:id', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo'),
    ...contaReceberValidation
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
            cliente,
            observacoes
        } = req.body;

        // Verificar se conta existe e pertence ao usuário
        const contaExistente = await database.get(
            'SELECT * FROM contas_receber WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!contaExistente) {
            return res.status(404).json({
                error: 'Conta a receber não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta já foi recebida
        if (contaExistente.status === 'recebido') {
            return res.status(400).json({
                error: 'Não é possível editar conta já recebida',
                code: 'ACCOUNT_ALREADY_RECEIVED'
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
            UPDATE contas_receber 
            SET descricao = ?, valor = ?, data_vencimento = ?, categoria_id = ?,
                cliente = ?, observacoes = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND usuario_id = ?
        `, [descricao, valor, data_vencimento, categoria_id, cliente, observacoes, id, userId]);

        // Log da atualização
        await database.logAudit(
            userId,
            'CONTA_RECEBER_UPDATED',
            'contas_receber',
            id,
            contaExistente,
            { descricao, valor, data_vencimento, categoria_id, cliente, observacoes },
            req
        );

        // Buscar conta atualizada
        const contaAtualizada = await database.get(`
            SELECT 
                cr.*,
                c.nome as categoria_nome,
                c.cor as categoria_cor
            FROM contas_receber cr
            LEFT JOIN categorias c ON cr.categoria_id = c.id
            WHERE cr.id = ? AND cr.usuario_id = ?
        `, [id, userId]);

        res.json({
            success: true,
            message: 'Conta a receber atualizada com sucesso',
            data: contaAtualizada
        });

    } catch (error) {
        console.error('❌ Erro ao atualizar conta a receber:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Marcar conta como recebida
router.post('/:id/receber', requireAuth, [
    param('id').isInt({ min: 1 }).withMessage('ID deve ser um número positivo'),
    body('data_recebimento')
        .optional()
        .isISO8601()
        .withMessage('Data de recebimento deve estar no formato YYYY-MM-DD'),
    body('valor_recebido')
        .optional()
        .isFloat({ min: 0.01 })
        .withMessage('Valor recebido deve ser positivo'),
    body('observacoes_recebimento')
        .optional()
        .trim()
        .isLength({ max: 500 })
        .withMessage('Observações do recebimento devem ter no máximo 500 caracteres'),
    body('desconto')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('Desconto deve ser um valor positivo'),
    body('juros')
        .optional()
        .isFloat({ min: 0 })
        .withMessage('Juros deve ser um valor positivo')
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
            data_recebimento = new Date().toISOString().split('T')[0],
            valor_recebido,
            observacoes_recebimento,
            desconto = 0,
            juros = 0
        } = req.body;

        // Verificar se conta existe e pertence ao usuário
        const conta = await database.get(
            'SELECT * FROM contas_receber WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a receber não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta já foi recebida
        if (conta.status === 'recebido') {
            return res.status(400).json({
                error: 'Conta já foi recebida',
                code: 'ALREADY_RECEIVED'
            });
        }

        // Calcular valor final recebido
        const valorOriginal = parseFloat(conta.valor);
        const valorComJuros = valorOriginal + parseFloat(juros);
        const valorFinalRecebido = valor_recebido || (valorComJuros - parseFloat(desconto));

        // Marcar como recebida
        await database.run(`
            UPDATE contas_receber 
            SET status = 'recebido', data_recebimento = ?, valor_recebido = ?,
                observacoes_recebimento = ?, desconto = ?, juros = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND usuario_id = ?
        `, [data_recebimento, valorFinalRecebido, observacoes_recebimento, desconto, juros, id, userId]);

        // Log do recebimento
        await database.logAudit(
            userId,
            'CONTA_RECEBER_RECEIVED',
            'contas_receber',
            id,
            conta,
            { 
                data_recebimento, 
                valor_recebido: valorFinalRecebido, 
                observacoes_recebimento,
                desconto,
                juros
            },
            req
        );

        res.json({
            success: true,
            message: 'Conta marcada como recebida com sucesso',
            data: {
                valor_original: valorOriginal,
                desconto: parseFloat(desconto),
                juros: parseFloat(juros),
                valor_recebido: valorFinalRecebido
            }
        });

    } catch (error) {
        console.error('❌ Erro ao marcar conta como recebida:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Cancelar conta a receber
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
            'SELECT * FROM contas_receber WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a receber não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta pode ser cancelada
        if (conta.status === 'recebido') {
            return res.status(400).json({
                error: 'Não é possível cancelar conta já recebida',
                code: 'CANNOT_CANCEL_RECEIVED'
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
            UPDATE contas_receber 
            SET status = 'cancelado', motivo_cancelamento = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND usuario_id = ?
        `, [motivo_cancelamento, id, userId]);

        // Log do cancelamento
        await database.logAudit(
            userId,
            'CONTA_RECEBER_CANCELLED',
            'contas_receber',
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
        console.error('❌ Erro ao cancelar conta a receber:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Excluir conta a receber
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
            'SELECT * FROM contas_receber WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        if (!conta) {
            return res.status(404).json({
                error: 'Conta a receber não encontrada',
                code: 'NOT_FOUND'
            });
        }

        // Verificar se conta pode ser excluída
        if (conta.status === 'recebido') {
            return res.status(400).json({
                error: 'Não é possível excluir conta já recebida',
                code: 'CANNOT_DELETE_RECEIVED'
            });
        }

        // Excluir conta
        await database.run(
            'DELETE FROM contas_receber WHERE id = ? AND usuario_id = ?',
            [id, userId]
        );

        // Log da exclusão
        await database.logAudit(
            userId,
            'CONTA_RECEBER_DELETED',
            'contas_receber',
            id,
            conta,
            null,
            req
        );

        res.json({
            success: true,
            message: 'Conta a receber excluída com sucesso'
        });

    } catch (error) {
        console.error('❌ Erro ao excluir conta a receber:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Relatório de contas a receber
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
            FROM contas_receber
            WHERE ${whereClause}
            GROUP BY status
        `, queryParams);

        // Resumo por categoria
        const resumoPorCategoria = await database.all(`
            SELECT 
                c.nome as categoria,
                c.cor as categoria_cor,
                COUNT(cr.id) as quantidade,
                SUM(cr.valor) as total_valor
            FROM contas_receber cr
            LEFT JOIN categorias c ON cr.categoria_id = c.id
            WHERE ${whereClause}
            GROUP BY cr.categoria_id, c.nome, c.cor
            ORDER BY total_valor DESC
        `, queryParams);

        // Resumo por cliente
        const resumoPorCliente = await database.all(`
            SELECT 
                cliente,
                COUNT(*) as quantidade,
                SUM(valor) as total_valor,
                SUM(CASE WHEN status = 'recebido' THEN valor_recebido ELSE 0 END) as total_recebido
            FROM contas_receber
            WHERE ${whereClause} AND cliente IS NOT NULL AND cliente != ''
            GROUP BY cliente
            ORDER BY total_valor DESC
            LIMIT 10
        `, queryParams);

        // Contas vencidas
        const contasVencidas = await database.all(`
            SELECT COUNT(*) as quantidade, SUM(valor) as total_valor
            FROM contas_receber
            WHERE ${whereClause} AND status = 'pendente' AND data_vencimento < date('now')
        `, queryParams);

        // Próximos vencimentos (próximos 7 dias)
        const proximosVencimentos = await database.all(`
            SELECT *
            FROM contas_receber
            WHERE ${whereClause} AND status = 'pendente' 
            AND data_vencimento BETWEEN date('now') AND date('now', '+7 days')
            ORDER BY data_vencimento ASC
        `, queryParams);

        // Análise de inadimplência
        const inadimplencia = await database.get(`
            SELECT 
                COUNT(*) as total_vencidas,
                SUM(valor) as valor_vencido,
                AVG(julianday('now') - julianday(data_vencimento)) as dias_medio_atraso
            FROM contas_receber
            WHERE ${whereClause} AND status = 'pendente' AND data_vencimento < date('now')
        `, queryParams);

        res.json({
            success: true,
            data: {
                periodo: { ano: parseInt(ano), mes: mes ? parseInt(mes) : null },
                resumo_por_status: resumoPorStatus,
                resumo_por_categoria: resumoPorCategoria,
                resumo_por_cliente: resumoPorCliente,
                contas_vencidas: contasVencidas[0] || { quantidade: 0, total_valor: 0 },
                proximos_vencimentos: proximosVencimentos,
                inadimplencia: inadimplencia || { total_vencidas: 0, valor_vencido: 0, dias_medio_atraso: 0 }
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