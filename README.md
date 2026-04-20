# Exercícios Pélvicos

App estático (HTML + CSS + JS puro, sem build) para guiar o protocolo de exercícios pélvicos da Jessica Gomes (Crefito 198480-F):

- 3 blocos (15s → 10s → 5s), cada um com:
  1. Contração leve (metade da força)
  2. Contração forte (força máxima)
  3. Contrai e solta (rápidas)
- Repetido por 5 minutos, 2× por dia.

## Recursos

- Timer grande e responsivo, pensado para celular
- Áudio (bips nas transições), vibração e voz (opcionais)
- Wake Lock: mantém a tela acesa durante a sessão
- Pausa/retomar, encerrar a qualquer momento
- Contador de sessões do dia (meta: 2), com reset automático à meia-noite
- Ajustes: duração total, descanso entre exercícios, velocidade dos pulsos

## Rodar localmente

Basta abrir `index.html` no navegador. Não precisa de servidor.

Para testar recursos dependentes de HTTPS (Wake Lock, vibração em alguns browsers), use um servidor local:

```bash
python -m http.server 8000
# ou
npx serve .
```

## Publicar no GitHub Pages

1. Crie um repositório público no GitHub (ex: `exercicios-pelvicos`).
2. Envie os arquivos:
   ```bash
   git init
   git add index.html styles.css app.js README.md
   git commit -m "App de exercícios pélvicos"
   git branch -M main
   git remote add origin https://github.com/SEU_USUARIO/exercicios-pelvicos.git
   git push -u origin main
   ```
3. No GitHub, vá em **Settings → Pages**.
4. Em **Source**, selecione **Deploy from a branch**, branch `main`, pasta `/ (root)`.
5. Em alguns minutos o app estará em `https://SEU_USUARIO.github.io/exercicios-pelvicos/`.

## Usar no celular

Abra o link do GitHub Pages no navegador do celular. No iPhone (Safari) ou Android (Chrome), toque em "Adicionar à tela de início" para usar como app.

Para melhor experiência:
- Deixe o volume do celular ligado (bips das transições)
- Conceda permissão para manter a tela ligada se solicitado
