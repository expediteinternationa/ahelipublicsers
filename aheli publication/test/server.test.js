const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { getSampleEbookConfig } = require("../ebook-config");
const authorUtils = require("../author-utils");
if (process.env.POSTGRES_TEST_URL) process.env.DATABASE_URL = process.env.POSTGRES_TEST_URL;
process.env.EBOOK_SAMPLE_ID = "test-sample-ebook";
process.env.EBOOK_SAMPLE_TITLE_EN = "Test sample eBook";
const {
  books, calculateOrder, validateCustomerDetails, verifyPaymentSignature, isLoopbackAddress, server, store
} = require("../server");
const importedBooks = require("../data/aaheli-books.json");
const { createStoreDatabase } = require("../database");
const postgresTestConfig = process.env.POSTGRES_TEST_URL
  ? { connectionString: process.env.POSTGRES_TEST_URL }
  : null;

test("sample eBook settings load from environment values and reject unsafe filenames", () => {
  const ebook = getSampleEbookConfig({
    EBOOK_SAMPLE_ID: "sample-from-env",
    EBOOK_SAMPLE_TITLE_EN: "Environment eBook",
    EBOOK_SAMPLE_TITLE_BN: "পরিবেশ ই-বই",
    EBOOK_SAMPLE_AUTHOR_EN: "Environment Author",
    EBOOK_SAMPLE_AUTHOR_BN: "পরিবেশ লেখক",
    EBOOK_SAMPLE_COVER_IMAGE: "/images/sample-cover.svg",
    EBOOK_SAMPLE_FILE: "environment-sample.pdf"
  });
  assert.equal(ebook.id, "sample-from-env");
  assert.deepEqual(ebook.title, { en: "Environment eBook", bn: "পরিবেশ ই-বই" });
  assert.deepEqual(ebook.author, { en: "Environment Author", bn: "পরিবেশ লেখক" });
  assert.equal(ebook.coverImage, "/images/sample-cover.svg");
  assert.equal(ebook.fileName, "environment-sample.pdf");
  assert.throws(() => getSampleEbookConfig({ EBOOK_SAMPLE_FILE: "..\\outside.pdf" }), /must be a PDF filename/);
});

test("demo sign-in is restricted to loopback addresses", () => {
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("192.168.1.10"), false);
});

test("catalogue has bilingual titles and valid INR prices", () => {
  assert.equal(importedBooks.length, 222);
  assert.equal(books.length, importedBooks.length + 1);
  assert.equal(new Set(books.map((book) => book.id)).size, books.length);
  assert.ok(books.every((book) => book.publisher !== "Desh Publication"));
  for (const book of books) {
    assert.ok(book.title.en);
    assert.ok(book.title.bn);
    assert.ok(book.category.en);
    assert.ok(book.category.bn);
    assert.ok(Number.isInteger(book.price) && book.price > 0);
    assert.ok(Number.isInteger(book.mrp) && book.mrp >= book.price);
  }
});

test("co-authored catalogue credits create individual author entries with shared books", () => {
  const authors = authorUtils.catalogueAuthors([
    { id: "shared", author: { en: "ASIM KR MAHANTI & Debabrata Sarkar" } },
    { id: "solo", author: { en: "Asim Kr Mahanti" } }
  ]);
  const asim = authors.find((author) => author.key === authorUtils.normalizeAuthorName("Asim Kr Mahanti"));
  const debabrata = authors.find((author) => author.key === authorUtils.normalizeAuthorName("Debabrata Sarkar"));

  assert.equal(asim.name, "Asim Kr Mahanti");
  assert.deepEqual(asim.books.map((book) => book.id).sort(), ["shared", "solo"]);
  assert.equal(debabrata.name, "Debabrata Sarkar");
  assert.deepEqual(debabrata.books.map((book) => book.id), ["shared"]);
  assert.equal(authorUtils.normalizeAuthorName("Dr. Asim Kr Mahanti"), asim.key);
  assert.equal(authorUtils.getAuthorImageSlug(asim.name), "asim-kr-mahanti");
});

test("public author list includes only admin profiles and matches their catalogue books", () => {
  const books = [
    { id: "first", author: { en: "Dr. Asim Kr Mahanti & Debabrata Sarkar" } },
    { id: "second", author: { en: "Asim Kr Mahanti" } }
  ];

  assert.deepEqual(authorUtils.configuredAuthors(books, []), []);
  assert.deepEqual(authorUtils.configuredAuthors(books, [
    { name: "Asim Kr Mahanti" }
  ]), [{
    key: authorUtils.normalizeAuthorName("Asim Kr Mahanti"),
    name: "Asim Kr Mahanti",
    books: [books[0], books[1]]
  }]);
});

test("English Success Master is listed with its cover and screenshot details", async (t) => {
  const book = books.find((item) => item.id === "english-success-master");
  assert.ok(book);
  assert.equal(book.title.en, "English Success Master");
  assert.equal(book.author.en, "Dr. S. Mukherjee");
  assert.equal(book.mrp, 500);
  assert.equal(book.price, 450);
  assert.equal(book.category.en, "B.Ed");

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}${book.coverImage}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()).subarray(0, 8),
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  );

  const catalogueResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/books`);
  const catalogue = await catalogueResponse.json();
  assert.equal(catalogueResponse.status, 200);
  assert.equal(catalogue.books.length, books.length);
  assert.ok(catalogue.books.some((item) => item.title.en === "PATHAKROME BHASAR BISTRITI"));
});

test("official catalogue cover images are served with their image content type", async (t) => {
  const book = books.find((item) => item.id === "bed-success-method-2");
  assert.ok(book);
  assert.match(book.coverImage, /^\/images\/original-covers\/source-383\.jpg$/);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}${book.coverImage}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()).subarray(0, 2),
    Buffer.from([0xff, 0xd8])
  );
});

test("contact section opens WhatsApp with a prefilled message for both numbers", async (t) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  const markup = await response.text();
  assert.equal(response.status, 200);
  const contactMethods = [...markup.matchAll(/<div class="contact-method"><strong>(Phone|WhatsApp|Email):<\/strong>/g)]
    .map(([, label]) => label);
  assert.deepEqual(contactMethods, ["Phone", "WhatsApp", "Email"]);
  const whatsappLinks = [...markup.matchAll(/href="(https:\/\/wa\.me\/[^"]+)"/g)]
    .map(([, href]) => new URL(href));
  assert.deepEqual(whatsappLinks.map((url) => [url.pathname, url.searchParams.get("text")]), [
    ["/919007428045", "Hello Aaheli Publishers, I need assistance with your books."],
    ["/919147070924", "Hello Aaheli Publishers, I need assistance with your books."]
  ]);
  assert.match(markup, /aria-label="Chat with Aaheli Publishers on WhatsApp at 9007428045"/);
  assert.match(markup, /aria-label="Chat with Aaheli Publishers on WhatsApp at 9147070924"/);
});

test("contact form page is available at /contact and book likes require sign-in", async (t) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(`${baseUrl}/contact`);
  const markup = await page.text();
  assert.equal(page.status, 200);
  assert.match(markup, /name="firstName"/);
  assert.match(markup, /name="lastName"/);
  assert.match(markup, /name="email"/);
  assert.match(markup, /name="phone"/);
  assert.match(markup, /name="queryRelated"/);
  assert.match(markup, /name="description"/);
  assert.match(markup, /href="\/track-order\.html"/);

  const invalidMessage = await fetch(`${baseUrl}/api/contact-messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ firstName: "Reader", lastName: "", email: "reader@example.com" })
  });
  assert.equal(invalidMessage.status, 400);

  const unauthorizedLike = await fetch(`${baseUrl}/api/books/english-success-master/like`, {
    method: "POST"
  });
  assert.equal(unauthorizedLike.status, 401);

  const homePage = await fetch(`${baseUrl}/`);
  const homeMarkup = await homePage.text();
  assert.match(homeMarkup, /href="\/contact" data-copy="navContact"/);
});

test("admin interface is limited to author profile management", async (t) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const page = await fetch(`${baseUrl}/admin`);
  assert.equal(page.status, 200);
  const markup = await page.text();
  assert.match(markup, /<title>Aaheli Publishers — Author Admin<\/title>/);
  assert.match(markup, /<body class="author-admin-only">/);
  assert.match(markup, /id="author-profile-form"/);
  assert.match(markup, /id="author-description"[^>]*maxlength="1000"/);
  assert.match(markup, /Admin · Author profiles/);

  const unauthorizedAnalytics = await fetch(`${baseUrl}/api/admin/analytics`);
  assert.equal(unauthorizedAnalytics.status, 401);
  const unauthorizedMessages = await fetch(`${baseUrl}/api/admin/contact-messages`);
  assert.equal(unauthorizedMessages.status, 401);
});

test("author profile administration is authenticated and accepts safe image uploads", async (t) => {
  const originalUsername = process.env.ADMIN_USERNAME;
  const originalPassword = process.env.ADMIN_PASSWORD;
  const originalListProfiles = store.listAuthorProfiles;
  const originalListBooks = store.listBooks;
  const originalSaveProfile = store.saveAuthorProfile;
  const originalDeleteAllProfiles = store.deleteAllAuthorProfiles;
  const profiles = new Map();
  const createdImages = [];
  process.env.ADMIN_USERNAME = "test-author-admin";
  process.env.ADMIN_PASSWORD = "another-long-test-password-2026";
  store.listAuthorProfiles = async () => [...profiles.values()];
  store.listBooks = async () => [{
    id: "shared-author-test-book",
    author: { en: "Asim Kr Mahanti & Debabrata Sarkar" }
  }];
  store.saveAuthorProfile = async (authorKey, name, description, imageFile) => {
    const previous = profiles.get(authorKey);
    const profile = {
      authorKey,
      name,
      description: description === null
        ? (previous ? previous.description : "")
        : description,
      imageFile: imageFile || (previous && previous.imageFile) || null,
      updatedAt: new Date()
    };
    profiles.set(authorKey, profile);
    return { profile, previousImageFile: previous ? previous.imageFile : null };
  };
  store.deleteAllAuthorProfiles = async () => {
    const deletedProfiles = [...profiles.values()].map(({ name, imageFile }) => ({ name, imageFile }));
    profiles.clear();
    return deletedProfiles;
  };

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
    else process.env.ADMIN_USERNAME = originalUsername;
    if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = originalPassword;
    store.listAuthorProfiles = originalListProfiles;
    store.listBooks = originalListBooks;
    store.saveAuthorProfile = originalSaveProfile;
    store.deleteAllAuthorProfiles = originalDeleteAllProfiles;
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await Promise.all(createdImages.map((file) => fs.unlink(file).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    })));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(`${baseUrl}/admin/authors`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="author-profile-form"/);
  assert.equal((await fetch(`${baseUrl}/api/admin/authors`)).status, 401);

  const loginResponse = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    })
  });
  assert.equal(loginResponse.status, 200);
  const sessionCookie = loginResponse.headers.get("set-cookie").split(";")[0];
  const headers = { Cookie: sessionCookie, "Content-Type": "application/json" };
  const oversizedLogin = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "x".repeat(20_000), password: "x" })
  });
  assert.equal(oversizedLogin.status, 413);

  const authorListResponse = await fetch(`${baseUrl}/api/admin/authors`, { headers });
  const authorList = await authorListResponse.json();
  assert.equal(authorListResponse.status, 200);
  assert.ok(authorList.catalogueAuthors.includes("Asim Kr Mahanti"));
  assert.ok(authorList.catalogueAuthors.includes("Debabrata Sarkar"));
  const unauthorizedClearResponse = await fetch(`${baseUrl}/api/admin/authors`, { method: "DELETE" });
  assert.equal(unauthorizedClearResponse.status, 401);

  const invalidImageResponse = await fetch(`${baseUrl}/api/admin/authors`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Asim Kr Mahanti", imageType: "image/svg+xml", imageData: "PHN2Zz4=" })
  });
  assert.equal(invalidImageResponse.status, 400);

  const invalidDescriptionResponse = await fetch(`${baseUrl}/api/admin/authors`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Asim Kr Mahanti", description: "x".repeat(1001) })
  });
  assert.equal(invalidDescriptionResponse.status, 400);

  const pngData = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8ioAAAAASUVORK5CYII=";
  const description = "Author of books shared by Asim and Debabrata.";
  const saveResponse = await fetch(`${baseUrl}/api/admin/authors`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Asim Kr Mahanti",
      description,
      imageType: "image/png",
      imageData: pngData
    })
  });
  const saved = await saveResponse.json();
  assert.equal(saveResponse.status, 200);
  assert.equal(saved.author.name, "Asim Kr Mahanti");
  assert.equal(saved.author.description, description);
  assert.match(saved.author.imageUrl, /^\/images\/authors\/profile-asim-kr-mahanti-[a-f0-9]+\.png$/);
  createdImages.push(path.resolve(__dirname, "..", "images", "authors", path.basename(saved.author.imageUrl)));

  const imageResponse = await fetch(new URL(saved.author.imageUrl, baseUrl));
  assert.equal(imageResponse.status, 200);
  assert.match(imageResponse.headers.get("content-type"), /image\/png/);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), Buffer.from(pngData, "base64"));

  const savedProfilesResponse = await fetch(`${baseUrl}/api/admin/authors`, { headers });
  const savedProfiles = await savedProfilesResponse.json();
  assert.equal(savedProfilesResponse.status, 200);
  assert.equal(savedProfiles.authors.length, 1);
  assert.equal(savedProfiles.authors[0].name, "Asim Kr Mahanti");
  assert.equal(savedProfiles.authors[0].description, description);

  const updateResponse = await fetch(`${baseUrl}/api/admin/authors`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Dr. Asim Kr Mahanti" })
  });
  const updated = await updateResponse.json();
  assert.equal(updateResponse.status, 200);
  assert.equal(updated.author.imageUrl, saved.author.imageUrl);
  assert.equal(updated.author.description, description);
  await fs.access(createdImages[0]);

  const clearResponse = await fetch(`${baseUrl}/api/admin/authors`, { method: "DELETE", headers });
  assert.equal(clearResponse.status, 200);
  assert.deepEqual(await clearResponse.json(), { deleted: 1 });
  assert.equal(profiles.size, 0);
  await assert.rejects(fs.access(createdImages[0]), { code: "ENOENT" });
});

test("order tracking page validates lookups and provides a customer-facing form", async (t) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const page = await fetch(`${baseUrl}/track-order.html`);
  assert.equal(page.status, 200);
  const markup = await page.text();
  assert.match(markup, /name="orderId"/);
  assert.match(markup, /value="order_demo_001"/);
  assert.match(markup, /Demo order ID pre-filled/);
  assert.doesNotMatch(markup, /name="phone"/);
  assert.match(markup, /account=sign-in&amp;returnTo=%2Ftrack-order\.html/);
  assert.match(markup, /account=register&amp;returnTo=%2Ftrack-order\.html">Register<\/a>/);

  const homePage = await fetch(`${baseUrl}/`);
  const homeMarkup = await homePage.text();
  assert.doesNotMatch(homeMarkup, /href="\/ebooks\.html"/);
  assert.doesNotMatch(homeMarkup, /mobileEbooks|>eBooks<\/span>/);
  assert.match(homeMarkup, /class="announcement-track-order" href="\/track-order\.html" data-copy="navTrackOrder">Track order<\/a>/);
  const ebooksPage = await fetch(`${baseUrl}/ebooks.html`);
  assert.equal(ebooksPage.status, 404);
  const ebooksApi = await fetch(`${baseUrl}/api/ebooks`);
  assert.equal(ebooksApi.status, 200);
  const ebooksResponse = await ebooksApi.json();
  assert.equal(ebooksResponse.demoMode, true);
  assert.equal(ebooksResponse.ebooks[0].id, "test-sample-ebook");
  assert.equal(ebooksResponse.ebooks[0].title.en, "Test sample eBook");
  const ebookRead = await fetch(`${baseUrl}/api/ebooks/test-sample-ebook/read-token`, { method: "POST" });
  assert.equal(ebookRead.status, 401);
  const privatePage = await fetch(`${baseUrl}/private-ebooks/example.pdf`);
  assert.equal(privatePage.status, 403);
  const headerMarkup = homeMarkup.split('<header class="site-header">')[1].split("</header>")[0];
  const searchFormIndex = headerMarkup.indexOf('id="book-search-form"');
  const navigationIndex = headerMarkup.indexOf('id="primary-navigation"');
  assert.ok(searchFormIndex >= 0 && navigationIndex > searchFormIndex);
  assert.ok(headerMarkup.includes('id="sign-in"'));

  const invalidLookup = await fetch(`${baseUrl}/api/order-tracking`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderId: "" })
  });
  assert.equal(invalidLookup.status, 400);
});

test("guest demo purchase is claimed after sign-in before the eBook can be read", async (t) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const sampleEbookPath = path.resolve(
    process.env.EBOOK_DIR || path.resolve(__dirname, "..", "private-ebooks"),
    getSampleEbookConfig().fileName
  );
  await fs.mkdir(path.dirname(sampleEbookPath), { recursive: true });
  let createdSampleEbook = false;
  try {
    await fs.writeFile(sampleEbookPath, Buffer.from("%PDF-1.4\n"), { flag: "wx" });
    createdSampleEbook = true;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  t.after(async () => {
    if (createdSampleEbook) await fs.unlink(sampleEbookPath);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const ebooksResponse = await fetch(`${baseUrl}/api/ebooks`);
  const ebooks = await ebooksResponse.json();
  assert.equal(ebooks.demoMode, true);
  assert.equal(ebooks.ebooks[0].purchased, false);
  assert.equal(ebooks.ebooks[0].pendingPurchase, false);
  const ebookId = ebooks.ebooks[0].id;

  const lockedTokenBeforePurchase = await fetch(`${baseUrl}/api/ebooks/${ebookId}/read-token`, {
    method: "POST"
  });
  assert.equal(lockedTokenBeforePurchase.status, 401);

  const purchaseResponse = await fetch(`${baseUrl}/api/ebooks/${ebookId}/demo-purchase`, {
    method: "POST",
  });
  assert.equal(purchaseResponse.status, 200);
  assert.deepEqual(await purchaseResponse.json(), {
    purchased: true, demo: true, requiresSignIn: true
  });
  const guestCookie = purchaseResponse.headers.get("set-cookie").split(";")[0];

  const pendingEbooksResponse = await fetch(`${baseUrl}/api/ebooks`, {
    headers: { Cookie: guestCookie }
  });
  const pendingEbooks = await pendingEbooksResponse.json();
  assert.equal(pendingEbooks.ebooks[0].purchased, false);
  assert.equal(pendingEbooks.ebooks[0].pendingPurchase, true);

  const lockedTokenAfterPurchase = await fetch(`${baseUrl}/api/ebooks/${ebookId}/read-token`, {
    method: "POST",
    headers: { Cookie: guestCookie }
  });
  assert.equal(lockedTokenAfterPurchase.status, 401);

  const loginResponse = await fetch(`${baseUrl}/api/account/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: guestCookie
    },
    body: JSON.stringify({ email: "demo@aaheli.com", password: "AaheliDemo123!" })
  });
  assert.equal(loginResponse.status, 200);
  assert.equal((await loginResponse.json()).account.email, "demo@aaheli.com");
  const cookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const accountResponse = await fetch(`${baseUrl}/api/account`, { headers: { Cookie: cookie } });
  assert.equal((await accountResponse.json()).authenticated, true);

  const purchasedEbooksResponse = await fetch(`${baseUrl}/api/ebooks`, { headers: { Cookie: cookie } });
  const purchasedEbooks = await purchasedEbooksResponse.json();
  assert.equal(purchasedEbooks.ebooks[0].purchased, true);
  assert.equal(purchasedEbooks.ebooks[0].pendingPurchase, false);

  const tokenResponse = await fetch(`${baseUrl}/api/ebooks/${ebookId}/read-token`, {
    method: "POST",
    headers: { Cookie: cookie }
  });
  assert.equal(tokenResponse.status, 200);
  const { token } = await tokenResponse.json();
  const pdfResponse = await fetch(
    `${baseUrl}/api/ebooks/${ebookId}/file?token=${encodeURIComponent(token)}`,
    { headers: { Cookie: cookie } }
  );
  assert.equal(pdfResponse.status, 200);
  assert.equal(pdfResponse.headers.get("content-type"), "application/pdf");
  assert.equal(pdfResponse.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'self'");
  assert.deepEqual(Buffer.from(await pdfResponse.arrayBuffer()).subarray(0, 4), Buffer.from("%PDF"));

  const rangedPdfResponse = await fetch(
    `${baseUrl}/api/ebooks/${ebookId}/file?token=${encodeURIComponent(token)}`,
    { headers: { Cookie: cookie, Range: "bytes=0-3" } }
  );
  assert.equal(rangedPdfResponse.status, 206);
  assert.match(rangedPdfResponse.headers.get("content-range"), /^bytes 0-3\/\d+$/);
  assert.equal(Buffer.from(await rangedPdfResponse.arrayBuffer()).toString(), "%PDF");

  const logoutResponse = await fetch(`${baseUrl}/api/account/logout`, {
    method: "POST",
    headers: { Cookie: cookie }
  });
  assert.equal(logoutResponse.status, 200);
  assert.match(logoutResponse.headers.get("set-cookie"), /Max-Age=0/);

  const staleSessionResponse = await fetch(`${baseUrl}/api/account`, {
    headers: { Cookie: "aaheli_customer_session=demo_expired-session" }
  });
  assert.equal(staleSessionResponse.status, 200);
  assert.equal((await staleSessionResponse.json()).authenticated, false);
  assert.match(staleSessionResponse.headers.get("set-cookie"), /Max-Age=0/);
});

test("order tracking reveals an order using its order ID only", async (t) => {
  if (!postgresTestConfig) return t.skip("Set POSTGRES_TEST_URL to run PostgreSQL integration tests.");
  const orderId = `order_${crypto.randomUUID()}`;
  await store.saveOrder(
    { id: orderId, amount: 20000, currency: "INR" },
    {
      name: "Reader",
      email: "reader@example.com",
      phone: "+919876543210",
      address: "Private address",
      city: "Kolkata",
      state: "West Bengal",
      pincode: "700001"
    },
    [{ id: books[0].id, title: books[0].title.en, quantity: 1, unitPrice: 200 }]
  );
  await store.markOrderPaid(orderId, `pay_${crypto.randomUUID()}`);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const lookup = (lookupOrderId) => fetch(`${baseUrl}/api/order-tracking`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orderId: lookupOrderId })
  });

  const notFound = await lookup(`order_not_found_${crypto.randomUUID()}`);
  assert.equal(notFound.status, 404);

  const matched = await lookup(orderId);
  const result = await matched.json();
  assert.equal(matched.status, 200);
  assert.equal(result.order.id, orderId);
  assert.equal(result.order.paymentStatus, "paid");
  assert.equal(result.order.fulfillmentStatus, "confirmed");
  assert.equal("customer" in result.order, false);
});

test("catalogue carries the supplied Aaheli titles and sale prices", () => {
  const semesterFourBook = books.find((book) => book.id === "bed-success-semester-4");
  assert.equal(semesterFourBook.title.en, "B.Ed Success Master Semester IV");
  assert.equal(semesterFourBook.author.en, "Asim Kr Mahanti & Debabrata Sarkar");

  const primaryTet = books.find((book) => book.id === "primary-tet-scanner");
  assert.equal(primaryTet.price, 587);
  assert.equal(primaryTet.mrp, 690);
  assert.ok(primaryTet.sections.includes("featured"));
  assert.ok(!books.some((book) => book.publisher === "Desh Publication"));
});

test("order total is calculated from trusted catalogue prices", () => {
  const book = books[0];
  assert.deepEqual(calculateOrder([{ id: book.id, quantity: 2 }]), {
    amount: book.price * 200,
    currency: "INR"
  });
});

test("order creation rejects invalid books and quantities", () => {
  assert.throws(() => calculateOrder([{ id: "not-a-book", quantity: 1 }]), /invalid/);
  assert.throws(() => calculateOrder([{ id: books[0].id, quantity: 11 }]), /invalid/);
  assert.throws(() => calculateOrder([]), /empty or invalid/);
});

test("delivery details are required and validated before creating a payment order", () => {
  const customer = {
    name: "Reader",
    email: "reader@example.com",
    phone: "+91 98765 43210",
    address: "12 Book Lane",
    city: "Kolkata",
    state: "West Bengal",
    pincode: "700001"
  };
  assert.equal(validateCustomerDetails(customer).phone, "+919876543210");
  assert.throws(() => validateCustomerDetails({ ...customer, pincode: "123" }), /check your email/);
  assert.throws(() => validateCustomerDetails({ ...customer, email: "" }), /complete all/);
});

test("payment verification accepts a valid signature and rejects a mismatch", () => {
  const secret = "test-secret";
  const orderId = "order_test123";
  const paymentId = "pay_test123";
  const signature = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");

  assert.equal(verifyPaymentSignature(orderId, paymentId, signature, secret), true);
  assert.equal(verifyPaymentSignature(orderId, paymentId, `${signature.slice(0, -2)}00`, secret), false);
  assert.equal(verifyPaymentSignature(orderId, paymentId, signature, "wrong-secret"), false);
});

test("PostgreSQL keeps the catalogue, book requests, and paid orders across restarts", async (t) => {
  if (!postgresTestConfig) return t.skip("Set POSTGRES_TEST_URL to run PostgreSQL integration tests.");
  let localStore;
  try {
    const requestTitle = `Bengali reader ${crypto.randomUUID()}`;
    const contactMessage = await localStore.saveContactMessage({
      firstName: "Reader",
      lastName: "Test",
      email: `contact-${crypto.randomUUID()}@example.com`,
      phone: "+919876543210",
      queryRelated: "Books Availability",
      description: "Please let me know when this book is available."
    });
    const orderId = `order_${crypto.randomUUID()}`;
    const paymentId = `pay_${crypto.randomUUID()}`;
    const customer = await localStore.createCustomerAccount(
      "Like Test Reader",
      `likes-${crypto.randomUUID()}@example.com`,
      crypto.randomBytes(16),
      crypto.randomBytes(64),
      crypto.randomBytes(32),
      new Date(Date.now() + 60 * 60 * 1000)
    );
    await localStore.addBookLike(books[0].id, customer.id);
    assert.equal(await localStore.addBookLike(books[0].id, customer.id), false);
    assert.deepEqual(await localStore.getBookLikeSummary(books[0].id, customer.id), {
      likeCount: 1,
      likedByCurrentUser: true
    });
    localStore = createStoreDatabase(postgresTestConfig, books);
    const request = await localStore.saveBookRequest(requestTitle, "reader@example.com");
    await localStore.saveOrder(
      { id: orderId, amount: 20000, currency: "INR" },
      { name: "Reader", email: "reader@example.com", phone: "+919876543210" },
      [{ id: books[0].id, title: books[0].title.en, quantity: 1, unitPrice: 200 }]
    );
    assert.equal(await localStore.markOrderPaid(orderId, paymentId), true);
    await localStore.close();
    localStore = null;

    localStore = createStoreDatabase(postgresTestConfig, []);
    assert.equal((await localStore.listBooks()).length, books.length);
    assert.equal((await localStore.getBookRequest(request.id)).title, requestTitle);
    const savedMessages = await localStore.listContactMessages();
    assert.ok(savedMessages.some((message) => message.id === contactMessage.id));
    assert.deepEqual(await localStore.getBookLikeSummary(books[0].id, customer.id), {
      likeCount: 1,
      likedByCurrentUser: true
    });
    assert.equal(await localStore.removeBookLike(books[0].id, customer.id), true);
    assert.deepEqual(await localStore.getBookLikeSummary(books[0].id, customer.id), {
      likeCount: 0,
      likedByCurrentUser: false
    });
    assert.equal((await localStore.getOrder(orderId)).status, "paid");
    assert.equal((await localStore.getOrder(orderId)).paymentId, paymentId);
    assert.equal((await localStore.getOrder(orderId)).fulfillmentStatus, "confirmed");
  } finally {
    if (localStore) await localStore.close();
  }
});

test("book request API persists valid requests and rejects invalid input", async (t) => {
  if (!postgresTestConfig) return t.skip("Set POSTGRES_TEST_URL to run PostgreSQL integration tests.");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const savedResponse = await fetch(`${baseUrl}/api/book-requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Test title", contact: "reader@example.com" })
  });
  const saved = await savedResponse.json();
  assert.equal(savedResponse.status, 201);
  assert.equal(saved.saved, true);
  assert.equal((await store.getBookRequest(saved.requestId)).title, "Test title");

  const invalidResponse = await fetch(`${baseUrl}/api/book-requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: " ", contact: "reader@example.com" })
  });
  assert.equal(invalidResponse.status, 400);
});

test("contact form submissions are persisted for admin review", async (t) => {
  if (!postgresTestConfig) return t.skip("Set POSTGRES_TEST_URL to run PostgreSQL integration tests.");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const message = {
    firstName: "Contact",
    lastName: "Reader",
    email: `message-${crypto.randomUUID()}@example.com`,
    phone: "+919876543210",
    queryRelated: "Order / Delivery",
    description: "Please help me check the status of my order."
  };
  const response = await fetch(`${baseUrl}/api/contact-messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(message)
  });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.equal(result.saved, true);
  const saved = (await store.listContactMessages()).find((item) => item.id === result.messageId);
  assert.equal(saved.email, message.email);
  assert.equal(saved.queryRelated, message.queryRelated);
  assert.equal(saved.description, message.description);
});

test("customer accounts support registration, persistent sessions, sign-in, and sign-out", async (t) => {
  if (!postgresTestConfig) return t.skip("Set POSTGRES_TEST_URL to run PostgreSQL integration tests.");
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const email = `reader-${crypto.randomUUID()}@example.com`;
  const password = "correct-horse-book-42";

  const registrationResponse = await fetch(`${baseUrl}/api/account/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullName: "Book Reader", email: email.toUpperCase(), password })
  });
  const registration = await registrationResponse.json();
  assert.equal(registrationResponse.status, 201);
  assert.equal(registration.account.email, email);
  assert.match(registrationResponse.headers.get("set-cookie"), /HttpOnly/);
  const registrationCookie = registrationResponse.headers.get("set-cookie").split(";")[0];

  const bookId = books[0].id;
  const likeResponse = await fetch(`${baseUrl}/api/books/${encodeURIComponent(bookId)}/like`, {
    method: "POST",
    headers: { Cookie: registrationCookie }
  });
  assert.equal(likeResponse.status, 200);
  assert.deepEqual(await likeResponse.json(), { likeCount: 1, likedByCurrentUser: true });
  const duplicateLike = await fetch(`${baseUrl}/api/books/${encodeURIComponent(bookId)}/like`, {
    method: "POST",
    headers: { Cookie: registrationCookie }
  });
  assert.deepEqual(await duplicateLike.json(), { likeCount: 1, likedByCurrentUser: true });
  const likedCatalogue = await fetch(`${baseUrl}/api/books`, {
    headers: { Cookie: registrationCookie }
  });
  const likedBook = (await likedCatalogue.json()).books.find((book) => book.id === bookId);
  assert.equal(likedBook.likeCount, 1);
  assert.equal(likedBook.likedByCurrentUser, true);

  const unlikeResponse = await fetch(`${baseUrl}/api/books/${encodeURIComponent(bookId)}/like`, {
    method: "DELETE",
    headers: { Cookie: registrationCookie }
  });
  assert.deepEqual(await unlikeResponse.json(), { likeCount: 0, likedByCurrentUser: false });

  const accountResponse = await fetch(`${baseUrl}/api/account`, {
    headers: { Cookie: registrationCookie }
  });
  assert.equal(accountResponse.status, 200);
  assert.equal((await accountResponse.json()).account.fullName, "Book Reader");

  const duplicateResponse = await fetch(`${baseUrl}/api/account/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fullName: "Another Reader", email, password })
  });
  assert.equal(duplicateResponse.status, 409);

  const failedLoginResponse = await fetch(`${baseUrl}/api/account/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "incorrect-password" })
  });
  assert.equal(failedLoginResponse.status, 401);

  const loginResponse = await fetch(`${baseUrl}/api/account/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.toUpperCase(), password })
  });
  assert.equal(loginResponse.status, 200);
  const loginCookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const logoutResponse = await fetch(`${baseUrl}/api/account/logout`, {
    method: "POST",
    headers: { Cookie: loginCookie }
  });
  assert.equal(logoutResponse.status, 200);
  assert.match(logoutResponse.headers.get("set-cookie"), /Max-Age=0/);

  const afterLogoutResponse = await fetch(`${baseUrl}/api/account`, {
    headers: { Cookie: loginCookie }
  });
  assert.equal(afterLogoutResponse.status, 200);
  assert.equal((await afterLogoutResponse.json()).authenticated, false);
});

test("admin login UI protects the sales report and Excel export", async (t) => {
  if (!postgresTestConfig) return t.skip("Set POSTGRES_TEST_URL to run PostgreSQL integration tests.");
  const originalUsername = process.env.ADMIN_USERNAME;
  const originalPassword = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_USERNAME = "test-admin";
  process.env.ADMIN_PASSWORD = "a-long-test-password-2026";
  await store.saveOrder(
    { id: "order_admin_test", amount: books[0].price * 200, currency: "INR" },
    { name: "Reader", email: "reader@example.com" },
    [{ id: books[0].id, title: books[0].title.en, quantity: 2, unitPrice: books[0].price }]
  );
  await store.markOrderPaid("order_admin_test", "pay_admin_test");

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    if (originalUsername === undefined) delete process.env.ADMIN_USERNAME;
    else process.env.ADMIN_USERNAME = originalUsername;
    if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = originalPassword;
    server.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const page = await fetch(`${baseUrl}/admin`);
  assert.equal(page.status, 200);
  const pageText = await page.text();
  assert.match(pageText, /name="username"/);
  assert.match(pageText, /name="password"/);
  assert.match(pageText, /id="books-tab"[^>]*>All books/);
  assert.match(pageText, /id="orders-tab"[^>]*>Orders/);
  assert.match(pageText, /id="contact-messages-tab"[^>]*>Contact messages/);

  const unauthorized = await fetch(`${baseUrl}/api/admin/report`);
  assert.equal(unauthorized.status, 401);
  const unauthorizedOrders = await fetch(`${baseUrl}/api/admin/orders`);
  assert.equal(unauthorizedOrders.status, 401);
  const unauthorizedAnalytics = await fetch(`${baseUrl}/api/admin/analytics`);
  assert.equal(unauthorizedAnalytics.status, 401);

  const failedLogin = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "wrong", password: "wrong" })
  });
  assert.equal(failedLogin.status, 401);

  const loginResponse = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    })
  });
  assert.equal(loginResponse.status, 200);
  assert.match(loginResponse.headers.get("set-cookie"), /HttpOnly/);
  const sessionCookie = loginResponse.headers.get("set-cookie").split(";")[0];

  const adminMessages = await fetch(`${baseUrl}/api/admin/contact-messages`, {
    headers: { Cookie: sessionCookie }
  });
  const messages = await adminMessages.json();
  assert.equal(adminMessages.status, 200);
  assert.ok(Array.isArray(messages.messages));

  const reportResponse = await fetch(`${baseUrl}/api/admin/report`, {
    headers: { Cookie: sessionCookie }
  });
  const report = await reportResponse.json();
  assert.equal(reportResponse.status, 200);
  assert.equal(report.paidOrderCount, 1);
  assert.equal(report.products.length, books.length);
  assert.equal(report.totalUnitsSold, 2);
  assert.equal(report.totalRevenuePaise, books[0].price * 200);
  assert.equal(report.products.find((book) => book.id === books[0].id).unitsSold, 2);
  const monthWithSales = report.months.find((month) => month.unitsSold === 2);
  assert.ok(monthWithSales);
  assert.equal(monthWithSales.revenuePaise, books[0].price * 200);

  const ordersResponse = await fetch(`${baseUrl}/api/admin/orders`, {
    headers: { Cookie: sessionCookie }
  });
  const orders = await ordersResponse.json();
  assert.equal(ordersResponse.status, 200);
  assert.ok(orders.orders.some((order) => order.id === "order_admin_test"));

  const updateOrderResponse = await fetch(`${baseUrl}/api/admin/order-fulfillment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie },
    body: JSON.stringify({ orderId: "order_admin_test", fulfillmentStatus: "processing" })
  });
  assert.equal(updateOrderResponse.status, 200);
  assert.equal((await store.getOrder("order_admin_test")).fulfillmentStatus, "processing");
  const invalidOrderUpdate = await fetch(`${baseUrl}/api/admin/order-fulfillment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: sessionCookie },
    body: JSON.stringify({ orderId: "order_admin_test", fulfillmentStatus: "not-a-status" })
  });
  assert.equal(invalidOrderUpdate.status, 400);

  const analyticsBefore = await store.getPageViewReport();
  await store.recordPageView("/");
  const analyticsResponse = await fetch(`${baseUrl}/api/admin/analytics`, {
    headers: { Cookie: sessionCookie }
  });
  const analytics = await analyticsResponse.json();
  assert.equal(analyticsResponse.status, 200);
  assert.equal(analytics.totalViews, analyticsBefore.totalViews + 1);
  assert.equal(analytics.days.length, 30);
  assert.ok(analytics.topPages.some((page) => page.path === "/" && page.views > 0));

  const exportResponse = await fetch(`${baseUrl}/api/admin/export.csv`, {
    headers: { Cookie: sessionCookie }
  });
  assert.equal(exportResponse.status, 200);
  assert.match(exportResponse.headers.get("content-disposition"), /aaheli-sales-report\.csv/);
  assert.match(await exportResponse.text(), /"Book title","Category","Sale price/);

  const monthlyExport = await fetch(`${baseUrl}/api/admin/export-monthly.csv`, {
    headers: { Cookie: sessionCookie }
  });
  assert.equal(monthlyExport.status, 200);
  assert.match(monthlyExport.headers.get("content-disposition"), /aaheli-monthly-sales\.csv/);
  assert.match(await monthlyExport.text(), /"Month","Paid orders","Books sold"/);

  const logoutResponse = await fetch(`${baseUrl}/api/admin/logout`, {
    method: "POST",
    headers: { Cookie: sessionCookie }
  });
  assert.equal(logoutResponse.status, 200);
  const loggedOutReport = await fetch(`${baseUrl}/api/admin/report`, {
    headers: { Cookie: sessionCookie }
  });
  assert.equal(loggedOutReport.status, 401);
});
