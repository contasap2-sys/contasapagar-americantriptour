const express = require('express');
const { query, validationResult } = require('express-validator');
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

// Validações para filtros do dashboard
const dashboardValidation = [
    query('periodo')
        .optional()
        .isIn(['7d', '30d', '90d', '6m', '1y', 'custom'])
        .withMessage('Período deve ser: 7d, 30d, 90d, 6m, 1y ou custom'),
    
    query('data_inicio')
        .optional()
        .isISO8601()
        .withMessage('Data de início deve estar no formato YYYY-MM-DD'),
    
    query('data_fim')
        .optional()
        .isISO8601()
        .withMessage('Data de fim deve estar no formato YYYY-MM-DD')
];

// Função para calcular datas baseadas no período
const calcularPeriodo = (periodo, dataInicio, dataFim) => {
    const hoje = new Date();
    let inicio, fim;

    if (periodo === 'custom' && dataInicio && dataFim) {
        inicio = new Date(dataInicio);
        fim = new Date(dataFim);
    } else {
        fim = new Date(hoje);
        fim.setHours(23, 59, 59, 999);

        switch (periodo) {
            case '7d':
                inicio = new Date(hoje.getTime() - 7 * 24 * 60 * 60 * 1000);
                break;
            case '30d':
                inicio = new Date(hoje.getTime() - 30 * 24 * 60 * 60 * 1000);
                break;
            case '90d':
                inicio = new Date(hoje.getTime() - 90 * 24 * 60 * 60 * 1000);
                break;
            case '6m':
                inicio = new Date(hoje);
                inicio.setMonth(inicio.getMonth() - 6);
                break;
            case '1y':
                inicio = new Date(hoje);
                inicio.setFullYear(inicio.getFullYear() - 1);
                break;
            default:
                inicio = new Date(hoje.getTime() - 30 * 24 * 60 * 60 * 1000);
        }
        inicio.setHours(0, 0, 0, 0);
    }

    return {
        inicio: inicio.toISOString().split('T')[0],
        fim: fim.toISOString().split('T')[0]
    };
};

// Dashboard principal
router.get('/', requireAuth, dashboardValidation, async (req, res) => {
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
        const { periodo = '30d', data_inicio, data_fim } = req.query;

        // Calcular período
        const { inicio, fim } = calcularPeriodo(periodo, data_inicio, data_fim);

        // Resumo geral de contas a pagar
        const resumoPagar = await database.get(`
            SELECT 
                COUNT(*) as total_contas,
                SUM(CASE WHEN status = 'pendente' THEN 1 ELSE 0 END) as pendentes,
                SUM(CASE WHEN status = 'pago' THEN 1 ELSE 0 END) as pagas,
                SUM(CASE WHEN status = 'vencido' THEN 1 ELSE 0 END) as vencidas,
                SUM(CASE WHEN status = 'cancelado' THEN 1 ELSE 0 END) as canceladas,
                SUM(valor) as valor_total,
                SUM(CASE WHEN status = 'pendente' THEN valor ELSE 0 END) as valor_pendente,
                SUM(CASE WHEN status = 'pago' THEN valor_pago ELSE 0 END) as valor_pago,
                SUM(CASE WHEN status = 'vencido' THEN valor ELSE 0 END) as valor_vencido
            FROM contas_pagar 
            WHERE usuario_id = ? AND data_vencimento BETWEEN ? AND ?
        `, [userId, inicio, fim]);

        // Resumo geral de contas a receber
        const resumoReceber = await database.get(`
            SELECT 
                COUNT(*) as total_contas,
                SUM(CASE WHEN status = 'pendente' THEN 1 ELSE 0 END) as pendentes,
                SUM(CASE WHEN status = 'recebido' THEN 1 ELSE 0 END) as recebidas,
                SUM(CASE WHEN status = 'vencido' THEN 1 ELSE 0 END) as vencidas,
                SUM(CASE WHEN status = 'cancelado' THEN 1 ELSE 0 END) as canceladas,
                SUM(valor) as valor_total,
                SUM(CASE WHEN status = 'pendente' THEN valor ELSE 0 END) as valor_pendente,
                SUM(CASE WHEN status = 'recebido' THEN valor_recebido ELSE 0 END) as valor_recebido,
                SUM(CASE WHEN status = 'vencido' THEN valor ELSE 0 END) as valor_vencido
            FROM contas_receber 
            WHERE usuario_id = ? AND data_vencimento BETWEEN ? AND ?
        `, [userId, inicio, fim]);

        // Fluxo de caixa (entradas vs saídas)
        const fluxoCaixa = {
            entradas: parseFloat(resumoReceber.valor_recebido || 0),
            saidas: parseFloat(resumoPagar.valor_pago || 0),
            saldo: parseFloat(resumoReceber.valor_recebido || 0) - parseFloat(resumoPagar.valor_pago || 0),
            pendente_receber: parseFloat(resumoReceber.valor_pendente || 0),
            pendente_pagar: parseFloat(resumoPagar.valor_pendente || 0),
            saldo_projetado: parseFloat(resumoReceber.valor_pendente || 0) - parseFloat(resumoPagar.valor_pendente || 0)
        };

        // Contas vencidas (alertas)
        const contasVencidasPagar = await database.all(`
            SELECT id, descricao, valor, data_vencimento,
                   julianday('now') - julianday(data_vencimento) as dias_vencido
            FROM contas_pagar 
            WHERE usuario_id = ? AND status = 'pendente' AND data_vencimento < date('now')
            ORDER BY data_vencimento ASC
            LIMIT 5
        `, [userId]);

        const contasVencidasReceber = await database.all(`
            SELECT id, descricao, valor, data_vencimento, cliente,
                   julianday('now') - julianday(data_vencimento) as dias_vencido
            FROM contas_receber 
            WHERE usuario_id = ? AND status = 'pendente' AND data_vencimento < date('now')
            ORDER BY data_vencimento ASC
            LIMIT 5
        `, [userId]);

        // Próximos vencimentos (próximos 7 dias)
        const proximosVencimentosPagar = await database.all(`
            SELECT id, descricao, valor, data_vencimento
            FROM contas_pagar 
            WHERE usuario_id = ? AND status = 'pendente' 
            AND data_vencimento BETWEEN date('now') AND date('now', '+7 days')
            ORDER BY data_vencimento ASC
            LIMIT 5
        `, [userId]);

        const proximosVencimentosReceber = await database.all(`
            SELECT id, descricao, valor, data_vencimento, cliente
            FROM contas_receber 
            WHERE usuario_id = ? AND status = 'pendente' 
            AND data_vencimento BETWEEN date('now') AND date('now', '+7 days')
            ORDER BY data_vencimento ASC
            LIMIT 5
        `, [userId]);

        // Análise por categoria (top 5)
        const categoriasPagar = await database.all(`
            SELECT 
                c.nome as categoria,
                c.cor as cor,
                COUNT(cp.id) as quantidade,
                SUM(cp.valor) as total_valor,
                SUM(CASE WHEN cp.status = 'pago' THEN cp.valor_pago ELSE 0 END) as valor_pago
            FROM contas_pagar cp
            LEFT JOIN categorias c ON cp.categoria_id = c.id
            WHERE cp.usuario_id = ? AND cp.data_vencimento BETWEEN ? AND ?
            GROUP BY cp.categoria_id, c.nome, c.cor
            ORDER BY total_valor DESC
            LIMIT 5
        `, [userId, inicio, fim]);

        const categoriasReceber = await database.all(`
            SELECT 
                c.nome as categoria,
                c.cor as cor,
                COUNT(cr.id) as quantidade,
                SUM(cr.valor) as total_valor,
                SUM(CASE WHEN cr.status = 'recebido' THEN cr.valor_recebido ELSE 0 END) as valor_recebido
            FROM contas_receber cr
            LEFT JOIN categorias c ON cr.categoria_id = c.id
            WHERE cr.usuario_id = ? AND cr.data_vencimento BETWEEN ? AND ?
            GROUP BY cr.categoria_id, c.nome, c.cor
            ORDER BY total_valor DESC
            LIMIT 5
        `, [userId, inicio, fim]);

        // Evolução mensal (últimos 6 meses)
        const evolucaoMensal = await database.all(`
            SELECT 
                strftime('%Y-%m', data_vencimento) as mes,
                SUM(CASE WHEN tipo = 'pagar' AND status = 'pago' THEN valor_pago ELSE 0 END) as saidas,
                SUM(CASE WHEN tipo = 'receber' AND status = 'recebido' THEN valor_recebido ELSE 0 END) as entradas
            FROM (
                SELECT data_vencimento, valor_pago, status, 'pagar' as tipo, valor_pago as valor_recebido
                FROM contas_pagar 
                WHERE usuario_id = ? AND data_vencimento >= date('now', '-6 months')
                UNION ALL
                SELECT data_vencimento, valor as valor_pago, status, 'receber' as tipo, valor_recebido
                FROM contas_receber 
                WHERE usuario_id = ? AND data_vencimento >= date('now', '-6 months')
            )
            GROUP BY mes
            ORDER BY mes ASC
        `, [userId, userId]);

        // Indicadores de performance
        const indicadores = await database.get(`
            SELECT 
                -- Taxa de inadimplência (contas a receber)
                ROUND(
                    (COUNT(CASE WHEN cr.status = 'pendente' AND cr.data_vencimento < date('now') THEN 1 END) * 100.0) / 
                    NULLIF(COUNT(cr.id), 0), 2
                ) as taxa_inadimplencia,
                
                -- Tempo médio de recebimento
                ROUND(
                    AVG(CASE WHEN cr.status = 'recebido' THEN 
                        julianday(cr.data_recebimento) - julianday(cr.data_vencimento) 
                    END), 1
                ) as tempo_medio_recebimento,
                
                -- Taxa de pontualidade (contas a pagar)
                ROUND(
                    (COUNT(CASE WHEN cp.status = 'pago' AND cp.data_pagamento <= cp.data_vencimento THEN 1 END) * 100.0) / 
                    NULLIF(COUNT(CASE WHEN cp.status = 'pago' THEN 1 END), 0), 2
                ) as taxa_pontualidade_pagamento
                
            FROM contas_receber cr
            CROSS JOIN contas_pagar cp
            WHERE cr.usuario_id = ? AND cp.usuario_id = ?
            AND cr.data_vencimento >= date('now', '-1 year')
            AND cp.data_vencimento >= date('now', '-1 year')
        `, [userId, userId]);

        // Maiores clientes (contas a receber)
        const maioresClientes = await database.all(`
            SELECT 
                cliente,
                COUNT(*) as total_contas,
                SUM(valor) as valor_total,
                SUM(CASE WHEN status = 'recebido' THEN valor_recebido ELSE 0 END) as valor_recebido,
                SUM(CASE WHEN status = 'pendente' THEN valor ELSE 0 END) as valor_pendente
            FROM contas_receber
            WHERE usuario_id = ? AND cliente IS NOT NULL AND cliente != ''
            AND data_vencimento BETWEEN ? AND ?
            GROUP BY cliente
            ORDER BY valor_total DESC
            LIMIT 5
        `, [userId, inicio, fim]);

        res.json({
            success: true,
            data: {
                periodo: {
                    inicio,
                    fim,
                    tipo: periodo
                },
                resumo: {
                    contas_pagar: {
                        total: parseInt(resumoPagar.total_contas || 0),
                        pendentes: parseInt(resumoPagar.pendentes || 0),
                        pagas: parseInt(resumoPagar.pagas || 0),
                        vencidas: parseInt(resumoPagar.vencidas || 0),
                        canceladas: parseInt(resumoPagar.canceladas || 0),
                        valor_total: parseFloat(resumoPagar.valor_total || 0),
                        valor_pendente: parseFloat(resumoPagar.valor_pendente || 0),
                        valor_pago: parseFloat(resumoPagar.valor_pago || 0),
                        valor_vencido: parseFloat(resumoPagar.valor_vencido || 0)
                    },
                    contas_receber: {
                        total: parseInt(resumoReceber.total_contas || 0),
                        pendentes: parseInt(resumoReceber.pendentes || 0),
                        recebidas: parseInt(resumoReceber.recebidas || 0),
                        vencidas: parseInt(resumoReceber.vencidas || 0),
                        canceladas: parseInt(resumoReceber.canceladas || 0),
                        valor_total: parseFloat(resumoReceber.valor_total || 0),
                        valor_pendente: parseFloat(resumoReceber.valor_pendente || 0),
                        valor_recebido: parseFloat(resumoReceber.valor_recebido || 0),
                        valor_vencido: parseFloat(resumoReceber.valor_vencido || 0)
                    }
                },
                fluxo_caixa: fluxoCaixa,
                alertas: {
                    contas_vencidas_pagar: contasVencidasPagar,
                    contas_vencidas_receber: contasVencidasReceber,
                    proximos_vencimentos_pagar: proximosVencimentosPagar,
                    proximos_vencimentos_receber: proximosVencimentosReceber
                },
                analises: {
                    categorias_pagar: categoriasPagar,
                    categorias_receber: categoriasReceber,
                    evolucao_mensal: evolucaoMensal,
                    maiores_clientes: maioresClientes
                },
                indicadores: {
                    taxa_inadimplencia: parseFloat(indicadores?.taxa_inadimplencia || 0),
                    tempo_medio_recebimento: parseFloat(indicadores?.tempo_medio_recebimento || 0),
                    taxa_pontualidade_pagamento: parseFloat(indicadores?.taxa_pontualidade_pagamento || 0)
                }
            }
        });

    } catch (error) {
        console.error('❌ Erro ao carregar dashboard:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Relatório de fluxo de caixa detalhado
router.get('/fluxo-caixa', requireAuth, [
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

        // Fluxo diário
        const fluxoDiario = await database.all(`
            SELECT 
                data_vencimento as data,
                SUM(CASE WHEN tipo = 'entrada' THEN valor ELSE 0 END) as entradas,
                SUM(CASE WHEN tipo = 'saida' THEN valor ELSE 0 END) as saidas,
                SUM(CASE WHEN tipo = 'entrada' THEN valor ELSE -valor END) as saldo_dia
            FROM (
                SELECT data_vencimento, 
                       CASE WHEN status = 'recebido' THEN valor_recebido ELSE valor END as valor,
                       'entrada' as tipo
                FROM contas_receber 
                WHERE ${whereClause}
                UNION ALL
                SELECT data_vencimento,
                       CASE WHEN status = 'pago' THEN valor_pago ELSE valor END as valor,
                       'saida' as tipo
                FROM contas_pagar 
                WHERE ${whereClause}
            )
            GROUP BY data_vencimento
            ORDER BY data_vencimento ASC
        `, [...queryParams, ...queryParams]);

        // Calcular saldo acumulado
        let saldoAcumulado = 0;
        const fluxoComSaldoAcumulado = fluxoDiario.map(item => {
            saldoAcumulado += parseFloat(item.saldo_dia);
            return {
                ...item,
                saldo_acumulado: saldoAcumulado,
                entradas: parseFloat(item.entradas),
                saidas: parseFloat(item.saidas),
                saldo_dia: parseFloat(item.saldo_dia)
            };
        });

        // Projeção futura (próximos 30 dias)
        const projecaoFutura = await database.all(`
            SELECT 
                data_vencimento as data,
                SUM(CASE WHEN tipo = 'entrada' THEN valor ELSE 0 END) as entradas_previstas,
                SUM(CASE WHEN tipo = 'saida' THEN valor ELSE 0 END) as saidas_previstas,
                SUM(CASE WHEN tipo = 'entrada' THEN valor ELSE -valor END) as saldo_previsto
            FROM (
                SELECT data_vencimento, valor, 'entrada' as tipo
                FROM contas_receber 
                WHERE usuario_id = ? AND status = 'pendente'
                AND data_vencimento BETWEEN date('now') AND date('now', '+30 days')
                UNION ALL
                SELECT data_vencimento, valor, 'saida' as tipo
                FROM contas_pagar 
                WHERE usuario_id = ? AND status = 'pendente'
                AND data_vencimento BETWEEN date('now') AND date('now', '+30 days')
            )
            GROUP BY data_vencimento
            ORDER BY data_vencimento ASC
        `, [userId, userId]);

        res.json({
            success: true,
            data: {
                periodo: { ano: parseInt(ano), mes: mes ? parseInt(mes) : null },
                fluxo_diario: fluxoComSaldoAcumulado,
                projecao_futura: projecaoFutura.map(item => ({
                    ...item,
                    entradas_previstas: parseFloat(item.entradas_previstas),
                    saidas_previstas: parseFloat(item.saidas_previstas),
                    saldo_previsto: parseFloat(item.saldo_previsto)
                })),
                resumo: {
                    total_entradas: fluxoComSaldoAcumulado.reduce((sum, item) => sum + item.entradas, 0),
                    total_saidas: fluxoComSaldoAcumulado.reduce((sum, item) => sum + item.saidas, 0),
                    saldo_final: saldoAcumulado
                }
            }
        });

    } catch (error) {
        console.error('❌ Erro ao gerar fluxo de caixa:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

// Análise de tendências
router.get('/tendencias', requireAuth, async (req, res) => {
    try {
        const userId = req.session.userId;

        // Análise dos últimos 12 meses
        const tendenciaMensal = await database.all(`
            SELECT 
                strftime('%Y-%m', data_vencimento) as mes,
                COUNT(CASE WHEN tipo = 'pagar' THEN 1 END) as total_contas_pagar,
                COUNT(CASE WHEN tipo = 'receber' THEN 1 END) as total_contas_receber,
                SUM(CASE WHEN tipo = 'pagar' AND status = 'pago' THEN valor_pago ELSE 0 END) as total_pago,
                SUM(CASE WHEN tipo = 'receber' AND status = 'recebido' THEN valor_recebido ELSE 0 END) as total_recebido,
                AVG(CASE WHEN tipo = 'pagar' THEN valor ELSE NULL END) as ticket_medio_pagar,
                AVG(CASE WHEN tipo = 'receber' THEN valor ELSE NULL END) as ticket_medio_receber
            FROM (
                SELECT data_vencimento, valor, valor_pago, status, 'pagar' as tipo, NULL as valor_recebido
                FROM contas_pagar 
                WHERE usuario_id = ? AND data_vencimento >= date('now', '-12 months')
                UNION ALL
                SELECT data_vencimento, valor, NULL as valor_pago, status, 'receber' as tipo, valor_recebido
                FROM contas_receber 
                WHERE usuario_id = ? AND data_vencimento >= date('now', '-12 months')
            )
            GROUP BY mes
            ORDER BY mes ASC
        `, [userId, userId]);

        // Análise de sazonalidade (por mês do ano)
        const sazonalidade = await database.all(`
            SELECT 
                strftime('%m', data_vencimento) as mes_ano,
                AVG(CASE WHEN tipo = 'pagar' AND status = 'pago' THEN valor_pago ELSE 0 END) as media_pago,
                AVG(CASE WHEN tipo = 'receber' AND status = 'recebido' THEN valor_recebido ELSE 0 END) as media_recebido,
                COUNT(CASE WHEN tipo = 'pagar' THEN 1 END) as freq_pagar,
                COUNT(CASE WHEN tipo = 'receber' THEN 1 END) as freq_receber
            FROM (
                SELECT data_vencimento, valor_pago, status, 'pagar' as tipo, NULL as valor_recebido
                FROM contas_pagar 
                WHERE usuario_id = ? AND data_vencimento >= date('now', '-2 years')
                UNION ALL
                SELECT data_vencimento, NULL as valor_pago, status, 'receber' as tipo, valor_recebido
                FROM contas_receber 
                WHERE usuario_id = ? AND data_vencimento >= date('now', '-2 years')
            )
            GROUP BY mes_ano
            ORDER BY mes_ano ASC
        `, [userId, userId]);

        // Crescimento percentual mês a mês
        const crescimento = [];
        for (let i = 1; i < tendenciaMensal.length; i++) {
            const atual = tendenciaMensal[i];
            const anterior = tendenciaMensal[i - 1];
            
            const crescimentoPago = anterior.total_pago > 0 
                ? ((atual.total_pago - anterior.total_pago) / anterior.total_pago) * 100 
                : 0;
            
            const crescimentoRecebido = anterior.total_recebido > 0 
                ? ((atual.total_recebido - anterior.total_recebido) / anterior.total_recebido) * 100 
                : 0;

            crescimento.push({
                mes: atual.mes,
                crescimento_pago: Math.round(crescimentoPago * 100) / 100,
                crescimento_recebido: Math.round(crescimentoRecebido * 100) / 100
            });
        }

        res.json({
            success: true,
            data: {
                tendencia_mensal: tendenciaMensal.map(item => ({
                    ...item,
                    total_pago: parseFloat(item.total_pago),
                    total_recebido: parseFloat(item.total_recebido),
                    ticket_medio_pagar: parseFloat(item.ticket_medio_pagar || 0),
                    ticket_medio_receber: parseFloat(item.ticket_medio_receber || 0)
                })),
                sazonalidade: sazonalidade.map(item => ({
                    ...item,
                    media_pago: parseFloat(item.media_pago),
                    media_recebido: parseFloat(item.media_recebido)
                })),
                crescimento
            }
        });

    } catch (error) {
        console.error('❌ Erro ao analisar tendências:', error);
        res.status(500).json({
            error: 'Erro interno do servidor',
            code: 'INTERNAL_SERVER_ERROR'
        });
    }
});

module.exports = router;