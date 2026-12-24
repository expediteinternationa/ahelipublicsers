# Aaheli Publishers app architecture

```mermaid
flowchart LR
  subgraph Browser["Browser"]
    Store["Storefront<br/>index.html · app.js · styles.css"]
    ContactPage["Contact form<br/>contact.html · contact.js"]
    Cart["localStorage<br/>saved cart"]
    CheckoutUI["Razorpay Checkout.js"]
    AdminUI["Admin dashboard<br/>admin.html"]
  end

  subgraph Server["Node.js HTTP server · server.js"]
    Static["Static file handler"]
    BooksAPI["Catalogue API<br/>GET /api/books"]
    RequestsAPI["Book request API<br/>POST /api/book-requests"]
    ContactAPI["Contact API<br/>POST /api/contact-messages"]
    LikesAPI["Book likes API<br/>POST / DELETE /api/books/:id/like"]
    CustomerAPI["Customer account API<br/>register · sign in · session · sign out"]
    PaymentAPI["Checkout API<br/>POST /api/create-order<br/>POST /api/verify-payment"]
    AdminAPI["Admin API<br/>login · reports · contact messages · CSV exports"]
    AdminAuth["In-memory admin sessions<br/>8-hour cookie · login lockout"]
    CustomerAuth["Persistent customer sessions<br/>hashed password and session token"]
    Config[".env configuration<br/>credentials · payment keys · database URL"]
  end

  subgraph Data["PostgreSQL · pg"]
    Books[("books")]
    Orders[("orders")]
    Requests[("book_requests")]
    ContactMessages[("contact_messages")]
    BookLikes[("book_likes")]
    Customers[("customer_accounts")]
    CustomerSessions[("customer_sessions")]
    SocialIdentities[("customer_social_identities")]
  end

  Gateway["Razorpay<br/>Orders API + Checkout"]

  Store -->|"page and asset requests"| Static
  AdminUI -->|"dashboard request"| Static
  Store <-->|"persist cart"| Cart
  Store -->|"load catalogue"| BooksAPI
  BooksAPI --> Books
  Store -->|"submit request"| RequestsAPI
  RequestsAPI --> Requests
  ContactPage -->|"submit contact form"| ContactAPI
  ContactAPI --> ContactMessages
  Store <-->|"signed-in likes"| LikesAPI
  LikesAPI --> BookLikes
  Store <-->|"register / sign in / account"| CustomerAPI
  CustomerAPI --> Customers
  CustomerAPI --> CustomerSessions
  CustomerAPI --> SocialIdentities

  Store -->|"validate cart and create order"| PaymentAPI
  PaymentAPI -->|"create Razorpay order"| Gateway
  PaymentAPI -->|"save pending order"| Orders
  PaymentAPI -->|"checkout key and order"| Store
  Store -->|"open checkout"| CheckoutUI
  CheckoutUI <-->|"payment"| Gateway
  CheckoutUI -->|"payment callback"| Store
  Store -->|"verify signature"| PaymentAPI
  PaymentAPI -->|"mark order paid"| Orders

  AdminUI -->|"sign in / reports / exports"| AdminAPI
  AdminAPI --> AdminAuth
  AdminAPI -->|"sales report"| Books
  AdminAPI -->|"paid and pending orders"| Orders
  AdminAPI -->|"review messages"| ContactMessages
  BookLikes --> Books
  BookLikes --> Customers
  Config -.-> Server
  Config -.-> PaymentAPI
```

The browser never receives the Razorpay secret. The server validates catalogue prices, creates payment orders with Razorpay, verifies the checkout signature, and persists order status. Admin reports and CSV exports are protected by the server's in-memory admin sessions. Payment status is updated from the checkout callback; this app does not currently implement a Razorpay webhook.

Customer passwords are stored as scrypt hashes, and customer sessions use random tokens stored only as hashes with a 30-day expiry. Email verification and password reset are not configured.
