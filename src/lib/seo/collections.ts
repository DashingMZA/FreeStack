import type { Category, CategoryColorToken, CategorySlug, Offer } from '../../types/resource.ts';

export interface SeoFaqItem {
  question: string;
  answer: string;
}

export interface SeoCollectionDefinition {
  slug: string;
  name: string;
  shortLabel: string;
  title: string;
  description: string;
  heroEyebrow: string;
  heroHeading: string;
  heroSummary: string;
  editorialIntro: string;
  /** Query string executed against `/api/offers` (without limit/offset/facets). */
  apiQueryString: string;
  /** Parent category slug if scoped to a single category. */
  parentCategory?: CategorySlug;
  /** Accent token class matching FreeStack's category palette. */
  accentColor: CategoryColorToken;
  /** High-intent global search phrases targeted by this hub. */
  keywords: string[];
  /** Slugs of closely related collection hubs for cross-linking. */
  relatedSlugs: string[];
  /** Concise, factual FAQ items rendered visibly and as FAQPage JSON-LD. */
  faqs: SeoFaqItem[];
  /** Predicate to determine whether an Offer belongs to this curated collection. */
  matchesOffer: (offer: Offer) => boolean;
}

export const SEO_COLLECTIONS: readonly SeoCollectionDefinition[] = [
  {
    slug: 'no-credit-card',
    name: 'No-Credit-Card Free Developer Tools',
    shortLabel: 'No Credit Card',
    title: 'Free Developer Tools Without Credit Card | FreeStack',
    description:
      'Compare 7,800+ free developer tools, AI APIs, MCP servers, hosting tiers, and databases that require no credit card, with verified limits.',
    heroEyebrow: 'No-Card Stack',
    heroHeading: 'Free Developer Tools With No Credit Card Required',
    heroSummary:
      'Every listing on this page can be started without entering a debit or credit card. Compare real usage quotas, rate limits, and official provider docs side by side.',
    editorialIntro:
      'Most "free" cloud and AI offers hide a mandatory billing card behind signup, creating surprise overage risk for students and indie developers. FreeStack audits payment card requirements directly from official provider pricing pages so you can ship side projects, prototypes, and production apps with zero billing friction.',
    apiQueryString: 'card=not_required&sort=relevance',
    accentColor: 'grass-green',
    keywords: [
      'free developer tools no credit card',
      'free tier without credit card',
      'always free developer stack',
      'free-for.dev alternative',
      'no card cloud hosting and apis',
    ],
    relatedSlugs: ['free-llm-apis', 'free-databases-no-card', 'always-free-cloud', 'no-api-key-apis'],
    faqs: [
      {
        question: 'Do these free developer tools really require no credit card?',
        answer:
          'Yes. Every resource in this collection is flagged as card_required: not_required based on provider documentation or open-source distribution so you can get started without adding a billing method.',
      },
      {
        question: 'How is FreeStack different from static GitHub lists like free-for.dev?',
        answer:
          'FreeStack structures every resource with filterable payment card rules, explicit usage quotas, pricing model labels, verification timestamps, and clickable links back to official HTTPS pricing documentation.',
      },
      {
        question: 'Are these permanent free tiers or temporary trials?',
        answer:
          'Each card clearly distinguishes permanently free tiers and open-source tools from limited-duration trials or promotional credits so you never get caught by a hidden paywall.',
      },
    ],
    matchesOffer: (o) => o.access.requirements.card_required === 'not_required',
  },
  {
    slug: 'no-api-key-apis',
    name: 'Free Public APIs With No API Key',
    shortLabel: 'No-API-Key APIs',
    title: 'Free Public APIs With No API Key Required | FreeStack',
    description:
      'Browse 1,000+ free public REST and JSON APIs that work with no API key or signup. Ideal for frontend demos, hackathons, and rapid prototypes.',
    heroEyebrow: 'Instant REST & JSON',
    heroHeading: 'Free Public APIs With No API Key Required',
    heroSummary:
      'Call live JSON and REST endpoints immediately without registration, OAuth handshakes, or secret rotation. Built for frontend demos, coding portfolios, and hackathons.',
    editorialIntro:
      'Finding reliable open APIs without authentication hurdles saves hours when prototyping dashboards, student assignments, or live frontend tutorials. This curated directory filters FreeStack’s 2,200+ public APIs down to endpoints tagged no-api-key across finance, government data, geocoding, weather, games, and developer utilities.',
    apiQueryString: 'category=apis-integrations&tag=no-api-key&sort=relevance',
    parentCategory: 'apis-integrations',
    accentColor: 'sky-blue',
    keywords: [
      'free public APIs no API key',
      'free REST APIs without authentication',
      'open JSON APIs for projects',
      'public-apis directory alternative',
      'no auth APIs for frontend',
    ],
    relatedSlugs: ['cors-enabled-apis', 'no-credit-card', 'free-llm-apis', 'always-free-cloud'],
    faqs: [
      {
        question: 'Can I use no-API-key public APIs without creating an account?',
        answer:
          'Yes. Endpoints tagged no-api-key allow direct HTTP requests without account signup or bearer tokens, making them ideal for quick prototypes, tutorials, and learning projects.',
      },
      {
        question: 'Can I call these APIs directly from browser JavaScript?',
        answer:
          'Many of them support browser CORS headers. If you need guaranteed client-side browser access without a proxy server, check our Free CORS-Enabled Public APIs collection.',
      },
      {
        question: 'Do free no-key APIs still have rate limits?',
        answer:
          'Yes, most public endpoints enforce IP-based fair-use rate limits to prevent abuse. Always cache responses where appropriate and review the official documentation linked on each resource page.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'apis-integrations' &&
      o.classification.tags.includes('no-api-key'),
  },
  {
    slug: 'cors-enabled-apis',
    name: 'Free CORS-Enabled Public APIs',
    shortLabel: 'CORS-Enabled APIs',
    title: 'Free CORS-Enabled Public APIs for Web Apps | FreeStack',
    description:
      'Discover 990+ free CORS-enabled public APIs you can call directly from browser JavaScript, React, and Vue apps without a backend proxy.',
    heroEyebrow: 'Frontend-Ready APIs',
    heroHeading: 'Free CORS-Enabled Public APIs for Browser Apps',
    heroSummary:
      'Skip backend proxy boilerplate. Browse nearly 1,000 free APIs with Cross-Origin Resource Sharing (CORS) enabled so fetch() works directly from React, Vue, Svelte, or static sites.',
    editorialIntro:
      'Nothing slows down a frontend project faster than hitting blocked cross-origin requests in the browser console. Every API listed here carries verified CORS support metadata so frontend engineers and students can query real data straight from static sites hosted on GitHub Pages, Cloudflare Pages, Netlify, or Vercel.',
    apiQueryString: 'category=apis-integrations&tag=cors-enabled&sort=relevance',
    parentCategory: 'apis-integrations',
    accentColor: 'sky-blue',
    keywords: [
      'free CORS enabled APIs',
      'browser friendly public APIs',
      'free APIs for React projects',
      'frontend public REST APIs',
      'APIs without CORS errors',
    ],
    relatedSlugs: ['no-api-key-apis', 'no-credit-card', 'always-free-cloud', 'free-databases-no-card'],
    faqs: [
      {
        question: 'Why does CORS support matter for public APIs?',
        answer:
          'Browsers block JavaScript fetch requests to third-party domains unless the API returns proper Access-Control-Allow-Origin headers. CORS-enabled APIs work directly from client-side code without needing a proxy server.',
      },
      {
        question: 'Are CORS-enabled APIs free for student and portfolio sites?',
        answer:
          'Yes. Every API in this collection offers free access, and you can combine it with no-credit-card static hosting to ship full portfolio apps for $0.',
      },
      {
        question: 'Which CORS APIs also require no API key?',
        answer:
          'Hundreds of listings overlap between CORS-enabled and no-api-key tags. Open any API detail page to inspect authentication requirements and official endpoint documentation.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'apis-integrations' &&
      o.classification.tags.includes('cors-enabled'),
  },
  {
    slug: 'free-llm-apis',
    name: 'Free AI & LLM APIs (No Credit Card)',
    shortLabel: 'Free LLM APIs',
    title: 'Free AI & LLM APIs Without Credit Card | FreeStack',
    description:
      'Compare free AI model and LLM APIs with no credit card required. Check exact rate limits, context windows, multimodal support, and docs.',
    heroEyebrow: 'Zero-Cost AI Inference',
    heroHeading: 'Free AI & LLM APIs With No Credit Card',
    heroSummary:
      'Compare verified free LLM APIs, vision models, speech endpoints, embeddings, and OpenAI-compatible gateways—including exact RPM/TPM rate limits and context windows.',
    editorialIntro:
      'Building AI-powered apps, coding assistants, and RAG pipelines does not require an immediate API bill. FreeStack tracks live free-tier AI providers including Gemini API, Groq, OpenRouter free models, Cloudflare Workers AI, Hugging Face Inference, and open-weights platforms with clear quota documentation.',
    apiQueryString: 'category=ai-ml&card=not_required&sort=relevance',
    parentCategory: 'ai-ml',
    accentColor: 'bubblegum-pink',
    keywords: [
      'free AI API no credit card',
      'best free LLM API 2026',
      'free LLM API rate limits',
      'OpenAI compatible free API',
      'free multimodal and vision AI API',
    ],
    relatedSlugs: ['official-mcp-servers', 'no-credit-card', 'typescript-mcp-servers', 'python-mcp-servers'],
    faqs: [
      {
        question: 'Which AI and LLM APIs offer a free tier with no credit card?',
        answer:
          'Several major inference providers—such as Google Gemini API free tier, Groq, OpenRouter free model endpoints, Hugging Face, and Cloudflare Workers AI—offer developer quotas without requiring a credit card upfront.',
      },
      {
        question: 'Are rate limits and context windows listed for each AI model?',
        answer:
          'Yes. FreeStack records requests-per-minute (RPM), daily quotas, token limits, context lengths, and modality tags (text, vision, code, audio, embeddings) directly from official provider docs.',
      },
      {
        question: 'Can I use these free LLM APIs with OpenAI-compatible SDKs?',
        answer:
          'Many listed inference gateways and model routers expose OpenAI-compatible chat completion endpoints. Open any listing to check SDK compatibility and official documentation.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'ai-ml' &&
      o.access.requirements.card_required === 'not_required',
  },
  {
    slug: 'official-mcp-servers',
    name: 'Official MCP Servers Directory',
    shortLabel: 'Official MCP',
    title: 'Official MCP Servers for Claude & Cursor | FreeStack',
    description:
      'Explore 450+ official Model Context Protocol (MCP) servers maintained by providers for Claude Desktop, Cursor, Windsurf, and AI coding agents.',
    heroEyebrow: 'Model Context Protocol',
    heroHeading: 'Official MCP Servers Maintained by Providers',
    heroSummary:
      'Connect Claude Desktop, Cursor, Claude Code, and custom AI agents directly to first-party official MCP servers for GitHub, cloud providers, databases, security, and fintech tools.',
    editorialIntro:
      'Official Model Context Protocol implementations are built and maintained directly by the underlying platform or vendor, offering higher reliability, safer auth flows, and up-to-date tool schemas than third-party wrappers. Filter over 450 official MCP servers across local and cloud runtimes.',
    apiQueryString: 'category=mcp&official=1&sort=relevance',
    parentCategory: 'mcp',
    accentColor: 'tangerine',
    keywords: [
      'official MCP servers',
      'MCP servers directory',
      'Claude Desktop MCP servers',
      'Cursor MCP servers',
      'Claude Code MCP integrations',
    ],
    relatedSlugs: ['typescript-mcp-servers', 'python-mcp-servers', 'local-mcp-servers', 'cloud-mcp-servers'],
    faqs: [
      {
        question: 'What is an official MCP server?',
        answer:
          'An official Model Context Protocol (MCP) server is published and maintained by the original tool vendor or platform team rather than an independent third-party wrapper.',
      },
      {
        question: 'Which AI coding tools work with these MCP servers?',
        answer:
          'Standard MCP servers work with Claude Desktop, Claude Code, Cursor, Windsurf, VS Code MCP clients, and any custom agent framework implementing the Model Context Protocol.',
      },
      {
        question: 'Should I review permissions before connecting an MCP server?',
        answer:
          'Yes. Always inspect source repositories, OAuth scopes, and local filesystem permissions before giving any MCP server access to credentials or production systems.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'mcp' &&
      (o.classification.tags.includes('official-implementation') || Boolean(o.metadata.featured)),
  },
  {
    slug: 'typescript-mcp-servers',
    name: 'Free TypeScript MCP Servers',
    shortLabel: 'TypeScript MCP',
    title: 'Free TypeScript MCP Servers Directory | FreeStack',
    description:
      'Browse 2,500+ open-source TypeScript and Node.js MCP servers with local and cloud setup options, tool scopes, and direct GitHub sources.',
    heroEyebrow: 'Node.js & TypeScript',
    heroHeading: 'Free TypeScript & Node.js MCP Servers',
    heroSummary:
      'Explore over 2,500 open-source TypeScript Model Context Protocol servers you can install via npx or deploy remotely for AI agents, developer tooling, browser automation, and databases.',
    editorialIntro:
      'TypeScript is the largest ecosystem in the Model Context Protocol community, making it fast to run servers locally with npx or deploy to Node.js and edge runtimes. Browse verified and community TypeScript MCP servers organized by use case and execution scope.',
    apiQueryString: 'category=mcp&lang=typescript&sort=relevance',
    parentCategory: 'mcp',
    accentColor: 'tangerine',
    keywords: [
      'TypeScript MCP servers',
      'Node.js MCP servers list',
      'npx MCP server directory',
      'open source MCP servers TypeScript',
      'free MCP servers for developers',
    ],
    relatedSlugs: ['python-mcp-servers', 'official-mcp-servers', 'local-mcp-servers', 'cloud-mcp-servers'],
    faqs: [
      {
        question: 'How do I run a TypeScript MCP server locally?',
        answer:
          'Most TypeScript MCP servers can be launched directly via npx or Node.js using stdio transport inside your Claude Desktop, Cursor, or VS Code MCP configuration file.',
      },
      {
        question: 'How many TypeScript MCP servers are indexed in FreeStack?',
        answer:
          'FreeStack indexes over 2,500 TypeScript MCP servers spanning developer tools, search, databases, browser automation, finance, and productivity workflows.',
      },
      {
        question: 'Are TypeScript MCP servers free and open source?',
        answer:
          'The vast majority are free open-source repositories on GitHub; some connect to external SaaS APIs that have their own free or paid tiers, which are noted on each detail page.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'mcp' && o.classification.tags.includes('lang:typescript'),
  },
  {
    slug: 'python-mcp-servers',
    name: 'Free Python MCP Servers',
    shortLabel: 'Python MCP',
    title: 'Free Python MCP Servers Directory | FreeStack',
    description:
      'Explore 1,500+ open-source Python MCP servers for AI agents, data workflows, databases, and automation with clear deployment scopes.',
    heroEyebrow: 'Python & FastMCP',
    heroHeading: 'Free Python MCP Servers for AI Agents',
    heroSummary:
      'Discover 1,500+ open-source Python Model Context Protocol servers runnable via uvx or pip for data science, RAG knowledge bases, fintech, security, and local automation.',
    editorialIntro:
      'Python powers AI engineering, scientific computing, and data pipelines—and over 1,500 MCP servers in FreeStack are written in Python (many built with FastMCP and runnable via uvx). Compare local and cloud-hosted Python MCP servers with direct links to source repos.',
    apiQueryString: 'category=mcp&lang=python&sort=relevance',
    parentCategory: 'mcp',
    accentColor: 'tangerine',
    keywords: [
      'Python MCP servers',
      'FastMCP servers list',
      'uvx MCP servers directory',
      'open source Python MCP tools',
      'AI agent Python MCP integrations',
    ],
    relatedSlugs: ['typescript-mcp-servers', 'official-mcp-servers', 'local-mcp-servers', 'free-llm-apis'],
    faqs: [
      {
        question: 'How do I install a Python MCP server?',
        answer:
          'Most modern Python MCP servers support zero-boilerplate execution with uvx or standard pip virtual environments, configured directly in your MCP client JSON file.',
      },
      {
        question: 'What categories are strongest in Python MCP servers?',
        answer:
          'Python excels in data extraction, knowledge and memory graphs, finance and market analysis, database connectors, scientific tools, and AI agent orchestration.',
      },
      {
        question: 'Do Python MCP servers run on macOS, Linux, and Windows?',
        answer:
          'Most pure-Python servers are cross-platform across macOS, Linux, and Windows. Check the OS tags and official repo README on each server detail page.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'mcp' && o.classification.tags.includes('lang:python'),
  },
  {
    slug: 'local-mcp-servers',
    name: 'Local MCP Servers (Privacy-First)',
    shortLabel: 'Local MCP',
    title: 'Local MCP Servers for macOS, Linux & Win | FreeStack',
    description:
      'Find 2,600+ free local Model Context Protocol (MCP) servers you can run privately on macOS, Linux, and Windows with Claude or Cursor.',
    heroEyebrow: 'Local Stdio Runtime',
    heroHeading: 'Free Local MCP Servers You Run on Your Machine',
    heroSummary:
      'Run over 2,600 local MCP servers directly on your laptop or workstation for private file access, git workflows, local databases, browser automation, and offline developer tooling.',
    editorialIntro:
      'Local MCP servers communicate over stdio right on your machine without sending local project files to a third-party hosted relay. Explore FreeStack’s catalog of 2,600+ local MCP implementations across macOS, Linux, and Windows.',
    apiQueryString: 'category=mcp&scope=local&sort=relevance',
    parentCategory: 'mcp',
    accentColor: 'tangerine',
    keywords: [
      'local MCP servers',
      'private stdio MCP servers',
      'macOS Linux Windows MCP servers',
      'self-hosted MCP servers list',
      'offline AI agent MCP tools',
    ],
    relatedSlugs: ['cloud-mcp-servers', 'official-mcp-servers', 'typescript-mcp-servers', 'python-mcp-servers'],
    faqs: [
      {
        question: 'What is the difference between local and cloud MCP servers?',
        answer:
          'Local MCP servers execute as a process on your own computer over stdio, giving direct access to local files, CLI tools, and local databases. Cloud MCP servers run remotely over HTTPS/SSE.',
      },
      {
        question: 'Are local MCP servers free to run?',
        answer:
          'Yes. Running a local MCP server process costs $0, though individual servers that wrap external SaaS APIs may require an API key for that upstream service.',
      },
      {
        question: 'Which operating systems are supported?',
        answer:
          'FreeStack tags local MCP servers for macOS, Linux, and Windows compatibility so you can filter directly inside the MCP category.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'mcp' && o.classification.tags.includes('scope:local'),
  },
  {
    slug: 'cloud-mcp-servers',
    name: 'Remote & Cloud MCP Servers',
    shortLabel: 'Cloud MCP',
    title: 'Remote & Cloud MCP Servers Directory | FreeStack',
    description:
      'Discover 2,400+ hosted and cloud-ready MCP servers for connecting AI coding agents to APIs, databases, fintech, and developer workflows.',
    heroEyebrow: 'Remote & Cloud Agents',
    heroHeading: 'Cloud & Remote MCP Servers Directory',
    heroSummary:
      'Browse 2,400+ cloud-capable MCP servers designed to integrate AI assistants with remote SaaS APIs, cloud platforms, observability stacks, CRM tools, and hosted data sources.',
    editorialIntro:
      'Cloud-scoped MCP servers bridge AI agents directly to hosted infrastructure, SaaS APIs, and team workflows without manual local runtime dependencies. Compare official and open-source cloud MCP servers across 20+ specialized subcategories.',
    apiQueryString: 'category=mcp&scope=cloud&sort=relevance',
    parentCategory: 'mcp',
    accentColor: 'tangerine',
    keywords: [
      'cloud MCP servers',
      'remote MCP servers directory',
      'hosted MCP servers list',
      'SSE and HTTP MCP servers',
      'SaaS MCP integrations',
    ],
    relatedSlugs: ['local-mcp-servers', 'official-mcp-servers', 'always-free-cloud', 'free-llm-apis'],
    faqs: [
      {
        question: 'When should I choose a cloud MCP server over a local one?',
        answer:
          'Choose cloud MCP servers when your AI assistant connects to remote SaaS tools, shared team workspaces, or web-based agent platforms where local stdio processes cannot run.',
      },
      {
        question: 'Can I host open-source cloud MCP servers on free tiers?',
        answer:
          'Yes. Many TypeScript and Python MCP servers deploy cleanly onto always-free serverless platforms like Cloudflare Workers, Fly.io, or Render free tiers.',
      },
      {
        question: 'How does FreeStack mark official cloud MCP servers?',
        answer:
          'Official vendor-maintained servers are highlighted in our Official MCP Servers collection and tagged with official-implementation.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'mcp' && o.classification.tags.includes('scope:cloud'),
  },
  {
    slug: 'free-databases-no-card',
    name: 'Free Databases & Backend (No Credit Card)',
    shortLabel: 'Free Databases',
    title: 'Free Databases & Backend Without Card | FreeStack',
    description:
      'Compare free PostgreSQL, MySQL, Redis, MongoDB, and serverless backend tiers that need no credit card, with exact storage and row limits.',
    heroEyebrow: 'Zero-Cost Data Layer',
    heroHeading: 'Free Databases & Serverless Backends (No Card)',
    heroSummary:
      'Ship production backends for $0. Compare free PostgreSQL, SQLite edge databases, Redis caches, MongoDB Atlas, vector stores, and BaaS platforms with no credit card required.',
    editorialIntro:
      'Choosing a database free tier requires looking beyond marketing headlines—pausing rules, row/storage caps, bandwidth quotas, and credit card gates all matter. FreeStack compares verified no-card database and backend providers side by side.',
    apiQueryString: 'category=databases-backend&card=not_required&sort=relevance',
    parentCategory: 'databases-backend',
    accentColor: 'grass-green',
    keywords: [
      'free PostgreSQL database no credit card',
      'free serverless database 2026',
      'free Redis and MongoDB hosting',
      'free backend hosting for side projects',
      'Supabase Neon Turso free tier limits',
    ],
    relatedSlugs: ['always-free-cloud', 'no-credit-card', 'free-llm-apis', 'no-api-key-apis'],
    faqs: [
      {
        question: 'What are the best free PostgreSQL databases with no credit card?',
        answer:
          'Popular no-card PostgreSQL tiers include Supabase, Neon, and Aiven free plans—each with different storage, compute-hour, and inactivity pause rules documented on FreeStack.',
      },
      {
        question: 'Do free database tiers pause after inactivity?',
        answer:
          'Some hosted free tiers auto-pause idle projects after 7 days or enforce monthly active compute hour caps. FreeStack highlights inactivity and quota restrictions on each offer detail page.',
      },
      {
        question: 'Are vector databases and Redis caches included?',
        answer:
          'Yes. This collection covers relational SQL, NoSQL document stores, serverless Redis/KV caches, auth backends, and vector databases for AI apps.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'databases-backend' &&
      o.access.requirements.card_required === 'not_required',
  },
  {
    slug: 'always-free-cloud',
    name: 'Always-Free Cloud Hosting & Serverless',
    shortLabel: 'Always-Free Cloud',
    title: 'Always-Free Cloud Hosting & Serverless | FreeStack',
    description:
      'Compare always-free cloud hosting, edge workers, static sites, and serverless platforms with verified monthly quotas and payment card rules.',
    heroEyebrow: 'Deploy for $0/mo',
    heroHeading: 'Always-Free Cloud Hosting & Serverless Platforms',
    heroSummary:
      'Deploy websites, APIs, containers, and edge functions without expiring 30-day trials. Compare permanent free tiers and open-source hosting options with clear bandwidth limits.',
    editorialIntro:
      'Many cloud providers advertise "$300 free credits" that vanish after 30 to 90 days. This collection filters out temporary trials to surface always-free cloud hosting, static site hosts, edge compute platforms, and serverless tiers you can rely on long term.',
    apiQueryString: 'category=cloud-hosting&pricing=free_tier,completely_free,open_source&sort=relevance',
    parentCategory: 'cloud-hosting',
    accentColor: 'daylight',
    keywords: [
      'always free cloud hosting',
      'free static and serverless hosting',
      'Cloudflare Pages Vercel Netlify free limits',
      'free backend hosting 2026',
      'permanent free tier cloud platforms',
    ],
    relatedSlugs: ['free-databases-no-card', 'no-credit-card', 'cors-enabled-apis', 'student-no-edu'],
    faqs: [
      {
        question: 'What does "always-free" cloud hosting mean?',
        answer:
          'Always-free tiers renew their monthly bandwidth, build minute, or request quotas indefinitely rather than expiring after a 14-day or 30-day promotional trial.',
      },
      {
        question: 'Do any always-free cloud providers still ask for a credit card?',
        answer:
          'Some hyperscalers (like AWS, GCP, or Oracle Cloud Always Free) require identity verification with a payment card, while platforms like Cloudflare Pages, Vercel Hobby, Netlify, and GitHub Pages require no card. Each card rule is labeled explicitly.',
      },
      {
        question: 'Can I host full-stack Node.js or Python apps for free?',
        answer:
          'Yes. Compare serverless function platforms, edge workers, and container hosts in this collection alongside free databases to run full-stack apps at $0.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'cloud-hosting' &&
      (o.classification.pricing_model === 'free_tier' ||
        o.classification.pricing_model === 'completely_free' ||
        o.classification.pricing_model === 'open_source'),
  },
  {
    slug: 'student-no-edu',
    name: 'Free Student Developer Tools Without .edu Email',
    shortLabel: 'Student (No .edu)',
    title: 'Free Student Dev Tools Without .edu Email | FreeStack',
    description:
      'Discover free developer tools, cloud tiers, courses, and packs students can claim immediately without needing a university .edu email address.',
    heroEyebrow: 'Open Student Stack',
    heroHeading: 'Free Student Developer Tools Without a .edu Email',
    heroSummary:
      'No university .edu email? No problem. Browse student-friendly developer tools, IDEs, cloud credits, and learning packs that accept alternative verification or open signup.',
    editorialIntro:
      'Millions of students worldwide attend schools or bootcamps that do not issue .edu email addresses. FreeStack separates strict .edu-only perks from open student-eligible developer tools so learners anywhere in the world can build real projects for free.',
    apiQueryString: 'category=student-benefits&verify=not_required&sort=relevance',
    parentCategory: 'student-benefits',
    accentColor: 'sunshine-yellow',
    keywords: [
      'student developer tools without edu email',
      'GitHub Student Developer Pack alternatives',
      'free developer tools for students worldwide',
      'student cloud credits no edu email',
      'free software for college students',
    ],
    relatedSlugs: ['no-credit-card', 'always-free-cloud', 'free-databases-no-card', 'free-llm-apis'],
    faqs: [
      {
        question: 'Can I get free developer tools as a student without a .edu email?',
        answer:
          'Yes. Every offer in this collection either accepts standard global signup without academic verification or supports alternative student proof rather than requiring a US .edu domain.',
      },
      {
        question: 'What if I DO have a university Student ID or .edu email?',
        answer:
          'Visit the main Student Benefits hub to unlock exclusive academic packs including GitHub Student Developer Pack, JetBrains Education licenses, and student cloud credits.',
      },
      {
        question: 'Are free computer science courses also included on FreeStack?',
        answer:
          'Yes. Visit our Learning Hub for 119+ free university courses, interactive web development curriculums, open technical books, and career roadmaps with zero paywalls.',
      },
    ],
    matchesOffer: (o) =>
      o.classification.category === 'student-benefits' &&
      o.eligibility.student_access !== 'exclusive' &&
      (o.classification.tags.includes('No Student ID Required') ||
        o.eligibility.student_access === 'eligible'),
  },
];

export const SEO_COLLECTION_BY_SLUG = new Map<string, SeoCollectionDefinition>(
  SEO_COLLECTIONS.map((c) => [c.slug, c])
);

export function getSeoCollectionBySlug(slug: string): SeoCollectionDefinition | undefined {
  return SEO_COLLECTION_BY_SLUG.get(slug);
}

/**
 * Returns the most relevant curated SEO collections for a given offer,
 * creating strong semantic internal links from all 7,881 offer pages up to key hubs.
 */
export function getMatchingCollectionsForOffer(
  offer: Offer,
  maxItems = 4
): SeoCollectionDefinition[] {
  const matches: SeoCollectionDefinition[] = [];
  // Prefer specific collections before the broad `no-credit-card` hub so links are hyper-relevant
  for (const col of SEO_COLLECTIONS) {
    if (col.slug === 'no-credit-card') continue;
    if (col.matchesOffer(offer)) {
      matches.push(col);
      if (matches.length >= maxItems) return matches;
    }
  }
  const noCard = SEO_COLLECTION_BY_SLUG.get('no-credit-card');
  if (noCard && noCard.matchesOffer(offer) && matches.length < maxItems) {
    matches.push(noCard);
  }
  return matches;
}

/**
 * Returns curated SEO collections closely tied to a given category hub.
 */
export function getCollectionsForCategory(
  categorySlug: CategorySlug
): SeoCollectionDefinition[] {
  return SEO_COLLECTIONS.filter((c) => c.parentCategory === categorySlug);
}

/**
 * Builds high-intent FAQ entries for an Offer page so search engines and AI
 * answer engines can extract direct answers to "Is X free?", "Does X need a card?",
 * and "What are X's limits?".
 */
export function buildOfferFaqItems(offer: Offer, category?: Category): SeoFaqItem[] {
  const name = offer.identity.name;
  const cardRule = offer.access.requirements.card_required;
  const cardAnswer =
    cardRule === 'not_required'
      ? `No. ${name} does not require a credit or debit card to start using its free tier according to FreeStack's catalog metadata.`
      : cardRule === 'required'
        ? `Yes. ${name} requires a payment card for account verification or billing protection even on its free plan.`
        : `Payment card requirements for ${name} are not explicitly confirmed in public documentation; verify on ${offer.identity.provider}'s official pricing page before signing up.`;

  const limitsSummary =
    offer.access.free_limits.length > 0
      ? offer.access.free_limits
          .slice(0, 4)
          .map(
            (l) =>
              `${l.name}: ${l.value === null ? 'Free' : String(l.value)}${l.period ? ` (${l.period})` : ''}`
          )
          .join('; ')
      : `${offer.classification.pricing_model.replace(/_/g, ' ')} access under ${offer.identity.provider}'s published free terms`;

  const validityType = offer.access.validity.type.replace(/_/g, ' ');
  const durationSuffix = offer.access.validity.duration
    ? ` (${offer.access.validity.duration})`
    : '';
  const expiryAnswer =
    offer.access.validity.type === 'ongoing'
      ? `${name} is categorized as ${validityType}${durationSuffix} access under the ${offer.classification.pricing_model.replace(/_/g, ' ')} model, though providers may update quotas at any time.`
      : `${name} has ${validityType}${durationSuffix} validity. Check the official pricing page linked on FreeStack for current renewal or expiration rules.`;

  return [
    {
      question: `Is ${name} free without a credit card?`,
      answer: cardAnswer,
    },
    {
      question: `What are the free tier limits for ${name}?`,
      answer: `${name} (${category?.name ?? offer.classification.category}) includes: ${limitsSummary}.`,
    },
    {
      question: `Does ${name} free access expire?`,
      answer: expiryAnswer,
    },
  ];
}

/**
 * Builds targeted FAQ items for a category landing page (Page 1).
 */
export function buildCategoryFaqItems(
  category: Category,
  totalCount: number,
  noCardCount: number
): SeoFaqItem[] {
  const countFmt = totalCount.toLocaleString('en-US');
  const noCardFmt = noCardCount.toLocaleString('en-US');
  const lowerName = category.name.toLowerCase();

  return [
    {
      question: `How many free ${lowerName} resources are listed on FreeStack?`,
      answer: `FreeStack currently indexes ${countFmt} free ${lowerName} tools and resources, each structured with pricing models, payment card rules, and direct links to official provider documentation.`,
    },
    {
      question: `How many ${lowerName} options require no credit card?`,
      answer: `${noCardFmt} of the ${countFmt} listed ${lowerName} resources can be used without entering a credit or debit card. Use the payment card filter on this page to narrow to no-card options immediately.`,
    },
    {
      question: `How does FreeStack verify ${lowerName} free tiers?`,
      answer: `FreeStack audits free-tier limits, credit card rules, and eligibility against official HTTPS documentation pages, separates permanent free plans from time-limited trials, and displays verification status on every listing.`,
    },
  ];
}

/**
 * High-intent global FAQ items for the FreeStack homepage.
 */
export const HOME_FAQ_ITEMS: readonly SeoFaqItem[] = [
  {
    question: 'What is FreeStack?',
    answer:
      'FreeStack is an open-source, login-free directory of 7,800+ free developer tools, AI model APIs, Model Context Protocol (MCP) servers, public APIs, cloud hosting tiers, databases, courses, and student developer packs—each labeled with real limits and payment card rules.',
  },
  {
    question: 'Do FreeStack developer tools require a credit card?',
    answer:
      'Over 99% of listings in FreeStack (7,800+ tools, MCP servers, and public APIs) require no credit card. You can browse all no-card options directly in our No-Credit-Card collection or filter any category by payment card requirement.',
  },
  {
    question: 'How is FreeStack better than static lists like free-for.dev or public-apis?',
    answer:
      'Instead of scrolling flat markdown pages, FreeStack gives you instant search, structured free-tier quotas, explicit credit card and .edu student rules, MCP language/scope filters, CORS and no-API-key filters, and official verification timestamps.',
  },
  {
    question: 'Does FreeStack require an account or track my bookmarks?',
    answer:
      'No. FreeStack is 100% account-free and cookie-free. Your saved developer stack stays privately in your own browser storage and can be exported or erased anytime.',
  },
];
