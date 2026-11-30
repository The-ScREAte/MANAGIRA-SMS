const path = require('path');
const {
  QUICK_START_RESOURCES,
  buildCanonicalDocumentationUrl,
  buildDocumentationPageData,
  createDocumentationArticle,
  createFeedbackFingerprint,
  deleteDocumentationArticle,
  duplicateDocumentationArticle,
  ensureDocumentationSchema,
  getDocumentationArticleById,
  listDocumentationArticles,
  recordHelpfulVote,
  searchDocumentationArticles,
  setDocumentationArticleStatus,
  updateDocumentationArticle,
} = require('../utils/documentationCenter');
const managiraFAQ = require('../utils/managiraFAQ');
const docsCatalog = require('../utils/docs/catalog');
const docsPresent = require('../utils/docs/present');
const { search: searchGuides } = require('../utils/docs/askDocs');
const db = require('../config/db');
const { uploadToS3, deleteFromS3 } = require('../middleware/s3Upload');

function isDocumentationAdmin(req) {
  const accountType = String(req.session && req.session.accountType || '').trim().toLowerCase();
  const userRole = String(req.session && req.session.userRole || '').trim().toLowerCase();
  return accountType === 'admin' || userRole === 'admin';
}

function buildDocumentationHeaderIdentity(req, documentationAdmin) {
  if (!documentationAdmin) {
    return {};
  }

  return {
    orgHeaderName: 'Admin',
    orgHeaderNickname: 'Admin',
    orgHeaderNicknameDisplay: 'Admin',
    orgHeaderLogo: '/images/managira.png',
  };
}

// Home › Help Center › topic › guide, for search engines (every crumb with its address).
const topicAnchor = (name) => docsPresent.plain(name).toLowerCase().replace(/[^a-z0-9]+/g, '-');
function breadcrumbItems(trail) {
  return [['Home', 'https://managira.com/'], ...trail].map(([name, item], index) => ({ '@type': 'ListItem', position: index + 1, name, item }));
}

// A guide's page title: "<guide> | Managira Help Center", shortened so it stays within 60 characters.
function pageTitleFor(title) {
  for (const suffix of [' | Managira Help Center', ' | Managira']) if ((title + suffix).length <= 60) return title + suffix;
  return title;
}

function buildStructuredData(article) {
  if (!article) {
    return {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Managira Help Center',
      description: 'Step-by-step guides for Managira, the K-12 student information system.',
      url: buildCanonicalDocumentationUrl(),
    };
  }

  // Search engines and AI assistants read this: the article, where it sits,
  // its FAQ (questions in <h3> under "Frequently asked questions") and its
  // first set of numbered steps.
  const url = buildCanonicalDocumentationUrl(article.slug);
  const html = String(article.contentHtml || '');
  const strip = (v) => String(v || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const graph = [{
    '@type': 'TechArticle',
    '@id': `${url}#article`,
    headline: article.title,
    name: article.title,
    description: article.seoDescription || article.excerpt || 'Documentation article',
    url,
    inLanguage: 'en',
    author: { '@type': 'Organization', name: 'Managira', url: 'https://managira.com' },
    publisher: { '@type': 'Organization', name: 'Managira', url: 'https://managira.com' },
    datePublished: article.createdAt,
    dateModified: article.updatedAt,
    articleSection: [article.topic, article.subtopic].filter(Boolean).join(' / '),
    keywords: article.tags,
    isPartOf: { '@type': 'WebSite', name: 'Managira Documentation', url: buildCanonicalDocumentationUrl() },
  }, {
    '@type': 'BreadcrumbList',
    itemListElement: breadcrumbItems([
      ['Help Center', buildCanonicalDocumentationUrl()],
      ...(article.topic ? [[article.topic, `${buildCanonicalDocumentationUrl()}#topic-${topicAnchor(article.topic)}`]] : []),
      [article.title, url],
    ]),
  }];
  const faqAt = html.search(/<h2[^>]*>\s*Frequently asked questions\s*<\/h2>/i);
  if (faqAt !== -1) {
    const faq = [];
    const re = /<h3[^>]*>([\s\S]*?)<\/h3>\s*<p[^>]*>([\s\S]*?)<\/p>/gi;
    let m;
    const part = html.slice(faqAt);
    while ((m = re.exec(part))) faq.push({ '@type': 'Question', name: strip(m[1]), acceptedAnswer: { '@type': 'Answer', text: strip(m[2]) } });
    if (faq.length) graph.push({ '@type': 'FAQPage', '@id': `${url}#faq`, mainEntity: faq });
  }
  const steps = html.match(/<ol[^>]*>([\s\S]*?)<\/ol>/i);
  if (steps) {
    const items = (steps[1].match(/<li[^>]*>[\s\S]*?<\/li>/gi) || []).map((li, i) => ({ '@type': 'HowToStep', position: i + 1, text: strip(li) })).filter((x) => x.text);
    if (items.length >= 2) graph.push({ '@type': 'HowTo', '@id': `${url}#howto`, name: article.title, step: items });
  }
  return { '@context': 'https://schema.org', '@graph': graph };
}

function escapeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function buildExcerpt(article) {
  return article && (article.seoDescription || article.excerpt || article.plainText || '');
}

function buildRelatedArticles(selectedArticle, allArticles = [], limit = 4) {
  if (!selectedArticle || !Array.isArray(allArticles) || allArticles.length === 0) {
    return [];
  }

  const selectedTags = new Set((selectedArticle.tags || []).map((tag) => String(tag || '').toLowerCase()));

  return allArticles
    .filter((candidate) => (
      candidate
      && candidate.slug
      && candidate.slug !== selectedArticle.slug
      && candidate.topic
      && selectedArticle.topic
      && String(candidate.topic).toLowerCase() === String(selectedArticle.topic).toLowerCase()
    ))
    .map((candidate) => {
      let score = 12;
      if (candidate.subtopic && selectedArticle.subtopic && candidate.subtopic === selectedArticle.subtopic) score += 8;

      const candidateTags = new Set((candidate.tags || []).map((tag) => String(tag || '').toLowerCase()));
      let sharedTags = 0;
      selectedTags.forEach((tag) => {
        if (candidateTags.has(tag)) sharedTags += 1;
      });
      score += sharedTags * 4;

      return { candidate, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => {
      if (right.score !== left.score) return right.score - left.score;
      return new Date(right.candidate.updatedAt || 0).getTime() - new Date(left.candidate.updatedAt || 0).getTime();
    })
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

function buildDocumentationBootstrap(pageData, isAdmin) {
  return {
    isDocumentationAdmin: isAdmin,
    quickStartResources: pageData.quickStartResources,
    featuredArticles: pageData.featuredArticles,
    selectedArticle: pageData.selectedArticle,
    articleIndex: pageData.index,
    availableTopics: pageData.availableTopics,
  };
}

function buildHelpKnowledge() {
  if (!Array.isArray(managiraFAQ)) {
    return [];
  }

  return managiraFAQ.map((item) => ({
    id: item.id,
    category: item.category,
    question: item.question,
    answer: item.answer,
    keywords: item.keywords || [],
  }));
}

function buildDocumentationSearchResources(resources = []) {
  const mappedResources = Array.isArray(resources)
    ? resources.map((resource) => ({
        title: resource.title,
        subtitle: resource.subtitle || resource.description || '',
        url: resource.url,
        external: Boolean(resource.external),
        keywords: [resource.key, resource.type, resource.title, resource.subtitle, resource.description].filter(Boolean),
      }))
    : [];

  return mappedResources.concat([
    {
      title: 'User Documentation Hub',
      subtitle: 'Browse all Managira guides in one place',
      url: '/legal/user-documentation',
      external: false,
      keywords: ['documentation hub', 'all guides', 'resources', 'docs'],
    },
    {
      title: 'Request a Demo',
      subtitle: 'Schedule a personalised live demo',
      url: '/legal/request-demo',
      external: false,
      keywords: ['demo', 'request', 'sales', 'live demo', 'schedule', 'book'],
    },
  ]);
}

function matchStaticResources(query) {
  const normalized = String(query || '').trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  const terms = normalized.split(/\s+/).filter((term) => term.length > 1);

  return QUICK_START_RESOURCES
    .map((resource) => {
      const url = String(resource.url || '').toLowerCase();
      let decodedUrl = url;
      try {
        decodedUrl = decodeURIComponent(url);
      } catch (_) {
        decodedUrl = url;
      }

      const haystack = [resource.title, resource.subtitle, resource.description, resource.key, resource.type, url, decodedUrl]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      let score = 0;
      if (haystack.includes(normalized)) {
        score += 8;
      }

      terms.forEach((term) => {
        if (haystack.includes(term)) {
          score += 2;
        }
      });

      return { resource, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 4)
    .map((entry) => entry.resource);
}

function buildMediaResponseHtml(media) {
  if (!media) return '';

  if (media.type === 'image') {
    const caption = media.caption ? `<figcaption>${media.caption}</figcaption>` : '';
    return `<figure class="doc-media doc-image"><img class="doc-inline-image" src="${media.url}" alt="${media.alt || media.title || 'Documentation image'}" data-caption="${media.caption || ''}">${caption}</figure>`;
  }

  if (media.type === 'video') {
    const caption = media.caption ? `<figcaption>${media.caption}</figcaption>` : '';
    return `<figure class="doc-media doc-video"><video class="doc-inline-video" controls playsinline preload="metadata" src="${media.url}"></video>${caption}</figure>`;
  }

  if (media.type === 'attachment') {
    const label = media.title || media.filename || 'Download attachment';
    return `<p><a class="doc-attachment-card" href="${media.url}" target="_blank" rel="noopener noreferrer">${label}</a></p>`;
  }

  return '';
}

// The guides people look for most (shown under the search box).
const POPULAR = [
  { slug: 'register-a-school-and-complete-first-time-setup', label: 'Set up your school' },
  { slug: 'create-and-add-student', label: 'Add a student' },
  { slug: 'mark-attendance-for-a-class', label: 'Take attendance' },
  { slug: 'report-card', label: 'Report cards' },
  { slug: 'parent-portal', label: 'Parent portal' },
  { slug: 'paygira-bills', label: 'Send a bill' },
  { slug: 'driver-app', label: 'Driver app' },
];

function docsLocals(articles) {
  return {
    layout: false,
    lp: require('../utils/landing'),
    docsIcon: docsPresent.icon,
    nav: docsPresent.navigation(articles),
    searchIndexJson: escapeJsonForScript(docsPresent.searchIndex(articles)),
  };
}

async function renderPublicIndex(req, res, pageData) {
  const locals = docsLocals(pageData.articles);
  const live = new Set(pageData.articles.map((article) => article.slug));
  return res.render('docs/index', {
    ...locals,
    title: 'Managira Help Center: guides for K-12 schools',
    description: 'Step-by-step guides with screenshots for Managira: set up your school, students, attendance, grades, report cards, families, buses and payments.',
    keywords: 'managira help center, managira documentation, student information system guide, k-12 sis help, school software how to',
    canonicalUrl: 'https://managira.com/legal/user-documentation',
    robots: 'index, follow, max-snippet:-1, max-image-preview:large',
    structuredData: {
      '@context': 'https://schema.org',
      '@graph': [
        buildStructuredData(null),
        { '@type': 'BreadcrumbList', itemListElement: breadcrumbItems([['Help Center', buildCanonicalDocumentationUrl()]]) },
        {
          '@type': 'ItemList',
          name: 'Managira guides',
          itemListElement: pageData.articles.filter((article) => article.status === 'active').map((article, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            url: buildCanonicalDocumentationUrl(article.slug),
            name: article.title,
          })),
        },
      ],
    },
    topics: locals.nav.map((group) => ({ ...group, anchor: docsPresent.plain(group.name).toLowerCase().replace(/[^a-z0-9]+/g, '-') })),
    popular: POPULAR.filter((item) => live.has(item.slug)),
    resources: QUICK_START_RESOURCES.filter((item) => item.type !== 'link'),
  });
}

async function renderPublicArticle(req, res, pageData, article) {
  const locals = docsLocals(pageData.articles);
  const prepared = docsPresent.prepareArticle(article.contentHtml);
  return res.render('docs/article', {
    ...locals,
    title: pageTitleFor(article.title),
    description: buildExcerpt(article),
    keywords: (article.tags || []).join(', '),
    canonicalUrl: buildCanonicalDocumentationUrl(article.slug),
    robots: 'index, follow, max-snippet:-1, max-image-preview:large',
    structuredData: buildStructuredData(article),
    article,
    body: prepared.html,
    toc: prepared.toc,
    minutes: prepared.minutes,
  });
}

async function renderDocumentationIndex(req, res) {
  const documentationAdmin = isDocumentationAdmin(req);
  const headerIdentity = buildDocumentationHeaderIdentity(req, documentationAdmin);

  await ensureDocumentationSchema(db);
  const pageData = await buildDocumentationPageData({
    includeDrafts: documentationAdmin,
    database: db,
  });
  if (!documentationAdmin) return renderPublicIndex(req, res, pageData);

  return res.render('legal&Compliance/userDocumentation', {
    title: 'User Documentation - Managira School Management System',
    description: 'Complete user documentation for Managira school management system.',
    keywords: 'managira user documentation, managira guide, school management guide',
    canonicalUrl: 'https://managira.com/legal/user-documentation',
    showFooterTopSection: true,
    docsTree: pageData.tree,
    allArticles: pageData.index,
    availableTopics: pageData.availableTopics,
    documentationAdmin,
    forceAdminHeader: documentationAdmin,
    ...headerIdentity,
  });
}

async function renderDocumentationArticle(req, res) {
  const documentationAdmin = isDocumentationAdmin(req);
  const headerIdentity = buildDocumentationHeaderIdentity(req, documentationAdmin);
  const requestedSlug = req.params.slug || null;
  // A link built from a missing value ("/null", "/undefined") is never a guide: answer at once, without reading any articles.
  if (requestedSlug && /^(null|undefined|nan)$/i.test(requestedSlug)) return res.status(404).type('text/plain').send('Not found');
  // An older address of a guide goes to its current page for good.
  if (requestedSlug && docsCatalog.REDIRECTS[requestedSlug]) {
    return res.redirect(301, `/legal/user-documentation/${docsCatalog.REDIRECTS[requestedSlug]}`);
  }

  await ensureDocumentationSchema(db);
  const pageData = await buildDocumentationPageData({
    includeDrafts: documentationAdmin,
    selectedSlug: requestedSlug,
    database: db,
  });

  if (!pageData.selectedArticle) {
    return res.status(404).render('legal&Compliance/userDocumentationArticle', {
      layout: false,
      title: 'Documentation Not Found - Managira',
      description: 'The requested Managira documentation article could not be found.',
      keywords: 'managira documentation, help center, article not found',
      canonicalUrl: buildCanonicalDocumentationUrl(),
      structuredData: buildStructuredData(null),
      showFooterTopSection: true,
      docsTree: pageData.tree,
      featuredArticles: pageData.featuredArticles,
      quickStartResources: pageData.quickStartResources,
      helpKnowledge: buildHelpKnowledge(),
      documentationSearchResources: buildDocumentationSearchResources(pageData.quickStartResources),
      selectedArticle: null,
      selectedSlug: null,
      availableTopics: pageData.availableTopics,
      documentationAdmin,
      docsBootstrapJson: escapeJsonForScript(buildDocumentationBootstrap(pageData, documentationAdmin)),
      pageNotFound: true,
      currentPath: req.originalUrl,
      ...headerIdentity,
    });
  }

  const selectedArticle = pageData.selectedArticle;
  if (!documentationAdmin) return renderPublicArticle(req, res, pageData, selectedArticle);
  const relatedArticles = buildRelatedArticles(selectedArticle, pageData.articles, 4);
  const title = selectedArticle
    ? `${selectedArticle.title} - Managira Documentation`
    : 'User Documentation - Managira';
  const description = selectedArticle
    ? buildExcerpt(selectedArticle)
    : 'Structured documentation, quick start guides, and searchable help articles for Managira.';
  const keywords = selectedArticle
    ? selectedArticle.tags.join(', ')
    : 'managira documentation, help center, user guide, school management documentation';
  const canonicalUrl = selectedArticle
    ? buildCanonicalDocumentationUrl(selectedArticle.slug)
    : buildCanonicalDocumentationUrl();

  return res.render('legal&Compliance/userDocumentationArticle', {
    layout: false,
    title,
    description,
    keywords,
    canonicalUrl,
    structuredData: buildStructuredData(selectedArticle),
    showFooterTopSection: true,
    docsTree: pageData.tree,
    featuredArticles: pageData.featuredArticles,
    quickStartResources: pageData.quickStartResources,
    relatedArticles,
    helpKnowledge: buildHelpKnowledge(),
    documentationSearchResources: buildDocumentationSearchResources(pageData.quickStartResources),
    selectedArticle,
    selectedSlug: requestedSlug,
    availableTopics: pageData.availableTopics,
    documentationAdmin,
    docsBootstrapJson: escapeJsonForScript(buildDocumentationBootstrap(pageData, documentationAdmin)),
    pageNotFound: false,
    currentPath: req.originalUrl,
    ...headerIdentity,
  });
}

async function renderHelpCenter(req, res) {
  const documentationAdmin = isDocumentationAdmin(req);

  await ensureDocumentationSchema(db);
  const pageData = await buildDocumentationPageData({
    includeDrafts: documentationAdmin,
    database: db,
  });

  const helpBootstrap = {
    isDocumentationAdmin: documentationAdmin,
    articleIndex: pageData.index,
    quickStartResources: pageData.quickStartResources,
    availableTopics: pageData.availableTopics,
  };

  return res.render('legal&Compliance/Help', {
    title: 'Help Center - Managira',
    description: 'Search the Managira help center across live documentation articles, quick start guides, and embedded onboarding resources.',
    keywords: 'managira help center, documentation search, school management help, support articles',
    canonicalUrl: 'https://managira.com/legal/help',
    success: req.flash('success'),
    error: req.flash('error'),
    showFooterTopSection: true,
    documentationAdmin,
    helpBootstrapJson: escapeJsonForScript(helpBootstrap),
    documentationResources: pageData.quickStartResources,
    currentPath: req.originalUrl,
  });
}

async function documentationSearchJson(req, res) {
  try {
    const documentationAdmin = isDocumentationAdmin(req);
    const includeDrafts = documentationAdmin;
    const q = String(req.query.q || '').trim();

    const articles = await searchDocumentationArticles(q, {
      includeDrafts,
      limit: 12,
      database: db,
    });

    return res.json({
      success: true,
      query: q,
      articles: articles.map((article) => ({
        id: article.id,
        slug: article.slug,
        title: article.title,
        topic: article.topic,
        subtopic: article.subtopic,
        status: article.status,
        featured: article.featured,
        seoDescription: article.seoDescription,
        excerpt: article.excerpt,
        updatedAt: article.updatedAt,
        breadcrumb: article.breadcrumb,
      })),
      resources: matchStaticResources(q),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Unable to search documentation right now.' });
  }
}

// The help center's search box: every word of every guide, each result linked to the section
// that matches (utils/docs/askDocs.js search). Read from the cached guides; nothing is written.
async function documentationFindJson(req, res) {
  try {
    const q = String(req.query.q || '').trim().slice(0, 200);
    const articles = await listDocumentationArticles({ includeDrafts: false });
    const out = searchGuides(q, articles, { limit: 8 });
    res.set('Cache-Control', 'public, max-age=300');
    return res.json({ success: true, ...out });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Unable to search the guides right now.' });
  }
}

async function documentationHelpfulVote(req, res) {
  try {
    const articleId = Number(req.body.articleId || req.body.article_id);
    const vote = String(req.body.vote || '').trim().toLowerCase();
    if (!Number.isInteger(articleId) || !['yes', 'no'].includes(vote)) {
      return res.status(400).json({ success: false, message: 'Invalid article feedback.' });
    }

    const article = await getDocumentationArticleById(articleId, { includeDrafts: true, database: db });
    if (!article) {
      return res.status(404).json({ success: false, message: 'Article not found.' });
    }

    const counts = await recordHelpfulVote(articleId, vote, createFeedbackFingerprint(req), { database: db });
    return res.json({
      success: true,
      counts,
      helpfulYes: counts.helpfulYes,
      helpfulNo: counts.helpfulNo,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Unable to record article feedback.' });
  }
}

async function documentationCreateArticle(req, res) {
  try {
    const article = await createDocumentationArticle(req.body, {
      userId: req.session.userId || null,
      database: db,
    });
    const pageData = await buildDocumentationPageData({ includeDrafts: true, database: db });
    return res.status(201).json({ success: true, article, index: pageData.index, topics: pageData.availableTopics });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Unable to create article.' });
  }
}

async function documentationUpdateArticle(req, res) {
  try {
    const articleId = Number(req.params.id);
    if (!Number.isInteger(articleId)) {
      return res.status(400).json({ success: false, message: 'Invalid article id.' });
    }

    const article = await updateDocumentationArticle(articleId, req.body, { database: db });
    const pageData = await buildDocumentationPageData({ includeDrafts: true, database: db });
    return res.json({ success: true, article, index: pageData.index, topics: pageData.availableTopics });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Unable to update article.' });
  }
}

async function documentationToggleStatus(req, res) {
  try {
    const articleId = Number(req.params.id);
    const status = String(req.body.status || '').trim().toLowerCase() === 'draft' ? 'draft' : 'active';
    if (!Number.isInteger(articleId)) {
      return res.status(400).json({ success: false, message: 'Invalid article id.' });
    }

    const article = await setDocumentationArticleStatus(articleId, status, { database: db });
    const pageData = await buildDocumentationPageData({ includeDrafts: true, database: db });
    return res.json({ success: true, article, index: pageData.index });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Unable to update article status.' });
  }
}

async function documentationDuplicateArticle(req, res) {
  try {
    const articleId = Number(req.params.id);
    if (!Number.isInteger(articleId)) {
      return res.status(400).json({ success: false, message: 'Invalid article id.' });
    }

    const article = await duplicateDocumentationArticle(articleId, {
      userId: req.session.userId || null,
      database: db,
    });
    const pageData = await buildDocumentationPageData({ includeDrafts: true, database: db });
    return res.status(201).json({ success: true, article, index: pageData.index, topics: pageData.availableTopics });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Unable to duplicate article.' });
  }
}

async function documentationDeleteArticle(req, res) {
  try {
    const articleId = Number(req.params.id);
    if (!Number.isInteger(articleId)) {
      return res.status(400).json({ success: false, message: 'Invalid article id.' });
    }

    const deletedArticle = await deleteDocumentationArticle(articleId, { database: db });
    if (!deletedArticle) {
      return res.status(404).json({ success: false, message: 'Article not found.' });
    }

    for (const media of deletedArticle.media || []) {
      if (!media.s3Key) continue;
      try {
        await deleteFromS3(media.s3Key);
      } catch (_) {
        // Ignore cleanup errors for already-missing media.
      }
    }

    const pageData = await buildDocumentationPageData({ includeDrafts: true, database: db });
    return res.json({ success: true, deletedId: articleId, index: pageData.index, topics: pageData.availableTopics });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || 'Unable to delete article.' });
  }
}

async function documentationUploadMedia(req, res) {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ success: false, message: 'No file was uploaded.' });
    }

    const mime = String(file.mimetype || '').toLowerCase();
    const isImage = mime.startsWith('image/');
    const isVideo = mime.startsWith('video/');
    const isAttachment = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/plain',
    ].includes(mime);

    if (!isImage && !isVideo && !isAttachment) {
      return res.status(400).json({ success: false, message: 'Unsupported file type for documentation media.' });
    }

    const safeName = path.basename(file.originalname || `upload-${Date.now()}`).replace(/[^a-zA-Z0-9._-]+/g, '-');
    const kind = isImage ? 'image' : (isVideo ? 'video' : 'attachment');
    const key = `documentation/articles/${Date.now()}-${safeName}`;
    const url = await uploadToS3(file, key);

    const media = {
      type: kind,
      url,
      s3Key: key,
      title: String(req.body.title || '').trim().slice(0, 200),
      caption: String(req.body.caption || '').trim().slice(0, 240),
      alt: String(req.body.alt || '').trim().slice(0, 200),
      mimeType: mime,
      filename: safeName,
    };

    return res.json({
      success: true,
      media,
      html: buildMediaResponseHtml(media),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Unable to upload documentation media.' });
  }
}

module.exports = {
  documentationCreateArticle,
  documentationDeleteArticle,
  documentationDuplicateArticle,
  documentationHelpfulVote,
  documentationFindJson,
  documentationSearchJson,
  documentationToggleStatus,
  documentationUpdateArticle,
  documentationUploadMedia,
  renderDocumentationArticle,
  renderDocumentationIndex,
};