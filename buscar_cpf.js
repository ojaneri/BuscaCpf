#!/usr/bin/env node

const puppeteer = require('puppeteer');

const cpf = process.argv[2];
const fullMode = process.argv[3] === '--full';

if (!cpf) {
  console.log('Uso: node buscar_cpf.js <CPF> [--full]');
  console.log('Exemplo: node buscar_cpf.js 11144477735');
  console.log('Exemplo completo: node buscar_cpf.js 11144477735 --full');
  console.log('');
  console.log('Opções:');
  console.log('  --full  Retorna dados completos (nome, url, benefícios, datas, valores)');
  process.exit(1);
}

const cpfClean = cpf.replace(/\D/g, '');
if (!/^\d{11}$/.test(cpfClean)) {
  console.log(JSON.stringify({ cpf, found: false, error: 'CPF inválido - deve conter 11 dígitos' }));
  process.exit(1);
}

function extractNome(html) {
  // Tenta múltiplas estratégias de extração
  let matches;

  // Procura por links com classe "link-busca-nome" - encontra todas e pega a primeira válida
  const allMatches = html.match(/<a[^>]*class="link-busca-nome"[^>]*>([^<]+)<\/a>/gi);
  if (allMatches) {
    for (const match of allMatches) {
      const extracted = match.match(/>([^<]+)<\/a>/);
      if (extracted && extracted[1] && !extracted[1].includes('{')) {
        const nome = extracted[1].trim();
        if (nome && nome.length > 3 && /[A-Z]/.test(nome)) {
          return nome;
        }
      }
    }
  }

  // Fallback: procura por span com classe nome
  matches = html.match(/<span[^>]*class="[^"]*nome[^"]*"[^>]*>([^<]+)<\/span>/i);
  if (matches && matches[1]) {
    return matches[1].trim();
  }

  // Fallback: procura por td com texto em maiúscula
  matches = html.match(/<td[^>]*>([A-Z][A-Z\s]{5,100})<\/td>/);
  if (matches && matches[1]) {
    return matches[1].trim();
  }

  // Fallback: procura por heading
  matches = html.match(/<h[1-3][^>]*>([A-Z\s]{5,100})<\/h[1-3]>/);
  if (matches && matches[1]) {
    return matches[1].trim();
  }

  return null;
}

(async () => {
  let browser;
  const maxRetries = 3;
  let retries = 0;

  const run = async () => {
    try {
      browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox']
      });

      const page = await browser.newPage();
      await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
      await page.setViewport({ width: 1366, height: 768 });

      const searchUrl = `https://portaldatransparencia.gov.br/pessoa-fisica/busca/lista?termo=${cpfClean}&pagina=1&tamanhoPagina=10`;
      await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 60000 });

      const pageContent = await page.content();

      if (pageContent.match(/<strong id="countResultados">\s*0\s*<\/strong>/)) {
        console.log(JSON.stringify({ cpf, found: false, error: 'Nenhum resultado encontrado' }));
        await browser.close();
        process.exit(0);
      }

      if (pageContent.includes('Foram encontrados') || pageContent.includes('resultado')) {
        let nome = extractNome(pageContent);

        if (!nome) {
          console.log(JSON.stringify({ cpf, found: true, nome: 'Desconhecido', full: false, error: 'Não foi possível extrair nome' }));
          await browser.close();
          process.exit(0);
        }

        if (!fullMode) {
          console.log(JSON.stringify({ cpf, found: true, nome, full: false }));
          await browser.close();
          process.exit(0);
        }

        const linkMatch = pageContent.match(/<a[^>]*class="link-busca-nome"[^>]*href="([^"]+)"/i);
        let detailUrl = searchUrl;

        if (linkMatch && linkMatch[1]) {
          detailUrl = linkMatch[1].startsWith('http') ? linkMatch[1] : 'https://portaldatransparencia.gov.br' + linkMatch[1];

          try {
            await page.goto(detailUrl, { waitUntil: 'networkidle2', timeout: 60000 });
            const detailHtml = await page.content();
            const detailData = extractFullData(detailHtml, cpfClean, nome, detailUrl);
            console.log(JSON.stringify(detailData, null, 2));
            await browser.close();
            process.exit(0);
          } catch (e) {
            // Continua com dados da página de busca se falhar
          }
        }

        const detailData = extractFullData(pageContent, cpfClean, nome, detailUrl);
        console.log(JSON.stringify(detailData, null, 2));
        await browser.close();
        process.exit(0);
      }

      console.log(JSON.stringify({ cpf, found: false, error: 'Nenhum resultado encontrado na resposta' }));
      await browser.close();
      process.exit(1);

    } catch (error) {
      if (browser) await browser.close();

      if (retries < maxRetries && (error.message.includes('timeout') || error.message.includes('net::ERR'))) {
        retries++;
        await new Promise(resolve => setTimeout(resolve, 2000 * retries));
        return run();
      }

      console.error(JSON.stringify({
        cpf,
        found: false,
        error: error.message,
        retries_attempted: retries
      }));
      process.exit(1);
    }
  };

  await run();
})();

function extractFullData(html, cpf, nome, url) {
  const data = {
    cpf,
    nome,
    url,
    found: true,
    full: true,
    beneficios: [],
    datas: {},
    valores: {},
    metadata: {}
  };

  // Extrai valores monetários
  const valoresRegex = /R\$\s+([\d.,]+)/g;
  const valores = [];
  let match;
  while ((match = valoresRegex.exec(html)) !== null) {
    valores.push(match[1]);
  }
  if (valores.length > 0) {
    data.valores.total = valores[valores.length - 1];
    data.valores.todos = [...new Set(valores)];
    data.valores.quantidade = valores.length;
  }

  // Extrai datas
  const dataRegex = /(\d{2}\/\d{2}\/\d{4})/g;
  const datas = html.match(dataRegex) || [];
  if (datas.length > 0) {
    data.datas.primeira = datas[0];
    data.datas.ultima = datas[datas.length - 1];
    data.datas.unicas = [...new Set(datas)];
    data.datas.quantidade = datas.length;
  }

  // Extrai benefícios
  const beneficiosPatterns = [
    { pattern: /aposentador?ia/gi, label: 'Aposentadoria' },
    { pattern: /pensão/gi, label: 'Pensão' },
    { pattern: /auxílio/gi, label: 'Auxílio' },
    { pattern: /bolsa\s+fam/gi, label: 'Bolsa Família' },
    { pattern: /benefício/gi, label: 'Benefício' },
    { pattern: /subvencao/gi, label: 'Subvenção' }
  ];

  beneficiosPatterns.forEach(({ pattern, label }) => {
    const matches = html.match(pattern);
    if (matches && matches.length > 0) {
      const existing = data.beneficios.find(b => b.tipo === label);
      if (!existing) {
        data.beneficios.push({
          tipo: label,
          ocorrencias: matches.length
        });
      }
    }
  });

  // Extrai seções de conteúdo
  const headingRegex = /<h[2-4][^>]*>([^<]+)<\/h[2-4]>/gi;
  const secoes = [];
  while ((match = headingRegex.exec(html)) !== null) {
    const secao = match[1].trim();
    if (secao && secao.length > 3 && secao.length < 100) {
      secoes.push(secao);
    }
  }
  if (secoes.length > 0) {
    data.metadata.secoes = [...new Set(secoes)];
  }

  // Conta tabelas
  const tableRegex = /<table[^>]*>/gi;
  const tables = html.match(tableRegex) || [];
  data.metadata.tabelas = tables.length;

  // Extrai linhas de texto importantes
  const tdRegex = /<td[^>]*>([^<]{5,})<\/td>/gi;
  let tdCount = 0;
  while ((match = tdRegex.exec(html)) !== null) {
    const cell = match[1].trim();
    if (cell.length > 5) tdCount++;
  }
  data.metadata.celulas = tdCount;

  return data;
}
