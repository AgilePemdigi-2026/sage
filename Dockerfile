ARG NODE_IMAGE=node:24-bookworm-slim@sha256:a5f4366e834695d5f363b920c104953a535d3a9864d1bdf74566a0ebe01daee5
ARG PHP_IMAGE=php:8.4-cli-bookworm@sha256:836ac6c672d1372a47c8fd61b625015bd07760f493fb2eaab2087636498a2b4b
ARG COMPOSER_IMAGE=composer:2.9.7@sha256:02062f7719ec9433a9d4256cfba1c792db96dc9db60a4a92e48264c9e166b877

FROM ${COMPOSER_IMAGE} AS composer
FROM ${NODE_IMAGE} AS node-base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl && rm -rf /var/lib/apt/lists/*
RUN npm install --global npm@11.17.0 && rm -rf /root/.npm

FROM ${PHP_IMAGE} AS worker-base
WORKDIR /app
COPY --from=node-base /usr/local/bin/node /usr/local/bin/node
COPY --from=node-base /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=composer /usr/bin/composer /usr/local/bin/composer
RUN apt-get update && apt-get install -y --no-install-recommends git unzip ca-certificates openssl && rm -rf /var/lib/apt/lists/*

FROM worker-base AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json .npmrc ./
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/analyzer-js/package.json packages/analyzer-js/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/analyzer-php/package.json packages/analyzer-php/package.json
COPY packages/documents/package.json packages/documents/package.json
RUN npm ci --cache /tmp/npm-cache && rm -rf /tmp/npm-cache /root/.npm
COPY tsconfig.json eslint.config.mjs cucumber.mjs cucumber-semantic.mjs cucumber-sprint2.mjs ./
COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts
COPY tests ./tests
COPY config ./config
COPY docs/evidence/corpora ./docs/evidence/corpora
COPY docs/evidence/semantic/oracle.json ./docs/evidence/semantic/oracle.json
RUN composer install --working-dir=packages/analyzer-php --no-dev --no-interaction --no-plugins --no-scripts --prefer-dist && composer clear-cache
# Next.js imports route handlers while collecting page data. This build-only URL
# satisfies module configuration; no database connection is opened during build.
RUN npm run db:generate && npm run check && DATABASE_URL=postgresql://sage:build-only@127.0.0.1:5432/sage_build_only npm run build

# Disposable acceptance-test image; not part of the product runtime.
FROM build AS bdd
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx --no-install playwright install --with-deps --only-shell chromium \
    && mkdir -p apps/web/.next/standalone/apps/web/.next/static apps/web/.next/standalone/apps/web/public artifacts/bdd \
    && cp -R apps/web/.next/static/. apps/web/.next/standalone/apps/web/.next/static/ \
    && cp -R apps/web/public/. apps/web/.next/standalone/apps/web/public/
CMD ["npm", "run", "test:bdd"]

FROM node-base AS worker-dependencies
COPY package.json package-lock.json .npmrc ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/analyzer-js/package.json packages/analyzer-js/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/analyzer-php/package.json packages/analyzer-php/package.json
COPY packages/documents/package.json packages/documents/package.json
RUN npm ci --omit=dev --workspace @sage/worker --include-workspace-root=false --cache /tmp/npm-cache && rm -rf /tmp/npm-cache /root/.npm

FROM node-base AS latex-engine
ARG TARGETARCH
RUN case "$TARGETARCH" in \
      amd64) arch=x86_64; sha=dfb82876f2986862996e564fa507a9e576e0c1e3bee63c2c1bd677c2543e6407 ;; \
      arm64) arch=aarch64; sha=1f59f9fb8eb65e8ba18658fc9016767e7d3e12488ded8b8fffa34254e51ce42c ;; \
      *) exit 1 ;; \
    esac \
    && node -e 'const c=require("crypto"),f=require("fs"); fetch(process.argv[1]).then(async r => { if (!r.ok) throw new Error(String(r.status)); const buf=Buffer.from(await r.arrayBuffer()); const got=c.createHash("sha256").update(buf).digest("hex"); if (got !== process.argv[2]) throw new Error("SHA256 mismatch: "+got); f.writeFileSync("/tmp/tectonic.tar.gz", buf); })' "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.15.0/tectonic-0.15.0-${arch}-unknown-linux-musl.tar.gz" "$sha" \
    && tar -xzf /tmp/tectonic.tar.gz -C /usr/local/bin tectonic \
    && rm -f /tmp/tectonic.tar.gz \
    && mkdir -p /tmp/tectonic-warm /tectonic-cache \
    && printf '\\documentclass[12pt,a4paper,oneside]{report}\n\\PassOptionsToPackage{table}{xcolor}\n\\usepackage[T1]{fontenc}\n\\usepackage[utf8]{inputenc}\n\\usepackage{newtxtext,newtxmath}\n\\usepackage[indonesian]{babel}\n\\addto\\captionsindonesian{\\renewcommand{\\contentsname}{DAFTAR ISI}}\n\\usepackage[a4paper,left=3cm,right=3cm,top=4.1cm,bottom=3cm,headheight=28pt,headsep=0.65cm]{geometry}\n\\usepackage{array,longtable,booktabs,tabularx,needspace,seqsplit,tocloft,titlesec,caption,indentfirst}\n\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta,positioning}\n\\usepackage[table]{xcolor}\n\\usepackage{fancyhdr}\n\\usepackage{hyperref}\n\\linespread{1.15}\n\\begin{document}\n\\tableofcontents\n\\clearpage\n\\chapter{Warmup}\n\\section{Section}\n\\subsection{Subsection}\n\\subsubsection{Subsubsection}\n{\\tiny\\texttt{a}}{\\scriptsize\\texttt{a}}{\\footnotesize\\texttt{a}}{\\small\\texttt{a}}{\\normalsize\\texttt{a}}{\\large\\texttt{a}}{\\Large\\texttt{a}}{\\LARGE\\texttt{a}}{\\huge\\texttt{a}}\n\\textit{Italic} \\textbf{Bold} \\textbf{\\textit{BoldItalic}}\n\\begin{itemize}\\item Item\\end{itemize}\n\\Needspace{4\\baselineskip}\n\\begin{center}\\resizebox{\\linewidth}{!}{\\begin{tikzpicture}\n\\node[draw=blue!65!black,fill=blue!6,rectangle] (a) at (0,0) {A};\n\\node[draw=blue!65!black,fill=blue!6,rounded corners=10pt] (b) at (3,0) {B};\n\\draw[draw=gray!80!black,thick,{Diamond[fill=gray!80!black]}-] (a) to (b);\n\\draw[draw=gray!80!black,thick,dashed,-{Stealth[fill=gray]}] (a) to[bend left=20] (b);\n\\end{tikzpicture}}\\captionof{figure}{Warmup}\\end{center}\n\\begin{tabularx}{\\linewidth}{|l|X|}\\hline A & B\\\\\\hline\\end{tabularx}\n\\begin{longtable}{|p{3cm}|p{3cm}|}\\hline\\rowcolor{green!12}\\textbf{A}&\\textbf{B}\\\\\\hline\\endhead\\href{https://example.com}{\\small\\texttt{\\seqsplit{abcdef}}}&Ok\\\\\\hline\\end{longtable}\n\\end{document}\n' > /tmp/tectonic-warm/warm.tex \
    && XDG_CACHE_HOME=/tectonic-cache /usr/local/bin/tectonic --untrusted --reruns 2 --outdir /tmp/tectonic-warm /tmp/tectonic-warm/warm.tex \
    && XDG_CACHE_HOME=/tectonic-cache /usr/local/bin/tectonic --untrusted --only-cached --reruns 2 --outdir /tmp/tectonic-warm /tmp/tectonic-warm/warm.tex \
    && rm -rf /tmp/tectonic-warm

FROM node-base AS web
COPY --from=latex-engine /usr/local/bin/tectonic /usr/local/bin/tectonic
COPY --from=latex-engine --chown=node:node /tectonic-cache/Tectonic /home/node/.cache/Tectonic
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 XDG_CACHE_HOME=/home/node/.cache SAGE_TECTONIC_ONLY_CACHED=1
COPY --from=build --chown=node:node /app/apps/web/.next/standalone /app
COPY --from=build --chown=node:node /app/apps/web/.next/static /app/apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public /app/apps/web/public
RUN mkdir -p /app/storage && chown node:node /app/storage
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]

FROM worker-base AS worker
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=worker-dependencies /app /app
RUN npx --no-install playwright install --with-deps --only-shell chromium && chmod -R a+rX /ms-playwright && rm -rf /var/lib/apt/lists/* /root/.npm
COPY --from=build /app/apps/worker /app/apps/worker
COPY --from=build /app/packages /app/packages
COPY --from=build /app/scripts /app/scripts
COPY --from=build /app/config /app/config
COPY --from=build /app/tests/fixtures /app/tests/fixtures
RUN groupadd --gid 1000 sage && useradd --uid 1000 --gid 1000 --create-home sage && mkdir -p /app/storage && chown sage:sage /app/storage
USER sage
CMD ["node", "--import", "tsx", "apps/worker/src/index.ts"]
