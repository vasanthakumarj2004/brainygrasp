/**
 * BrainyGrasp SEO configuration & structured data helpers.
 * Canonical origin: https://brainygrasp.com
 */

export const SITE_URL = 'https://brainygrasp.com';
export const SITE_NAME = 'BrainyGrasp';
export const DEFAULT_OG_IMAGE = `${SITE_URL}/images/icon-512.png`;
export const BRAND_LOGO_URL = `${SITE_URL}/images/logo.jpeg`;
export const THEME_COLOR = '#1e4fa3';

export interface PageSEO {
  path: string;
  title: string;
  description: string;
  keywords?: string;
  ogType?: 'website' | 'article' | 'product';
  image?: string;
  noIndex?: boolean;
  changefreq?: 'daily' | 'weekly' | 'monthly' | 'yearly';
  priority?: number;
}

export const PAGES_SEO: Record<string, PageSEO> = {
  '/': {
    path: '/',
    title: 'BrainyGrasp | Educational Toys & Learning Games for Kids in India',
    description:
      'Shop screen-free educational toys, card games, puzzles, and STEM kits for ages 0–10+ in India. Free shipping above ₹999.',
    keywords:
      'educational toys India, learning games for kids, screen-free toys, BrainyGrasp, STEM toys, kids gifts',
    ogType: 'website',
    changefreq: 'daily',
    priority: 1.0,
  },
  '/shop-by-age': {
    path: '/shop-by-age',
    title: 'Shop Educational Toys by Age (0–3, 3+, 6+, 8+) | BrainyGrasp',
    description:
      'Find age-appropriate learning toys and games tailored for infants, toddlers, early learners, and older kids.',
    ogType: 'website',
    changefreq: 'weekly',
    priority: 0.9,
  },
  '/shop-by-category': {
    path: '/shop-by-category',
    title: 'Shop Educational Toys by Category | BrainyGrasp',
    description:
      'Browse educational toys by category including puzzles, board games, arts & crafts, and skill-building kits.',
    ogType: 'website',
    changefreq: 'weekly',
    priority: 0.9,
  },
  '/collections': {
    path: '/collections',
    title: 'All Educational Toy Collections & Gift Bundles | BrainyGrasp',
    description:
      'Explore all BrainyGrasp collections, new launches, birthday gifts, return gifts, and value toy bundles.',
    ogType: 'website',
    changefreq: 'weekly',
    priority: 0.9,
  },
  '/parents-choice': {
    path: '/parents-choice',
    title: "Parents' Choice Top-Rated Learning Toys | BrainyGrasp",
    description:
      'Discover best-selling, parent-approved educational toys loved by families across India.',
    ogType: 'website',
    changefreq: 'weekly',
    priority: 0.8,
  },
  '/gift-finder': {
    path: '/gift-finder',
    title: 'Kids Gift Finder — Find the Perfect Learning Toy | BrainyGrasp',
    description:
      'Answer a few quick questions to get personalized educational toy gift recommendations for any age and budget.',
    ogType: 'website',
    changefreq: 'weekly',
    priority: 0.8,
  },
  '/rewards': {
    path: '/rewards',
    title: 'BrainyGrasp Rewards & Offers',
    description:
      'Earn rewards, unlock exclusive discounts, and save on BrainyGrasp educational toys.',
    ogType: 'website',
    changefreq: 'monthly',
    priority: 0.7,
  },
  '/blogs': {
    path: '/blogs',
    title: 'Parenting & Play-Based Learning Blog | BrainyGrasp',
    description:
      'Read practical guides on motor skills, art activities, role play, and screen-free fun for kids.',
    ogType: 'website',
    changefreq: 'weekly',
    priority: 0.8,
  },
  '/blog-art-activities': {
    path: '/blog-art-activities',
    title: 'Creative Art Activities for Kids at Home | BrainyGrasp Blog',
    description:
      'Fun, low-mess art and craft activities that boost creativity and fine motor development in children.',
    ogType: 'article',
    changefreq: 'monthly',
    priority: 0.7,
  },
  '/blog-motor-skills': {
    path: '/blog-motor-skills',
    title: 'Building Fine Motor Skills Through Play | BrainyGrasp Blog',
    description:
      'Simple play-based activities and toys that strengthen hand-eye coordination and fine motor skills.',
    ogType: 'article',
    changefreq: 'monthly',
    priority: 0.7,
  },
  '/blog-role-play': {
    path: '/blog-role-play',
    title: 'Benefits of Pretend & Role Play for Kids | BrainyGrasp Blog',
    description:
      'How pretend play supports imagination, social skills, language development, and emotional growth.',
    ogType: 'article',
    changefreq: 'monthly',
    priority: 0.7,
  },
  '/blog-summer-activities': {
    path: '/blog-summer-activities',
    title: 'Screen-Free Summer Activities for Kids | BrainyGrasp Blog',
    description:
      'Engaging indoor and outdoor summer activities to keep children learning and entertained all break.',
    ogType: 'article',
    changefreq: 'monthly',
    priority: 0.7,
  },
  '/about': {
    path: '/about',
    title: 'About Us | BrainyGrasp',
    description:
      'Learn about BrainyGrasp and our mission to make hands-on, screen-free learning joyful for every child.',
    ogType: 'website',
    changefreq: 'monthly',
    priority: 0.6,
  },
  '/faqs': {
    path: '/faqs',
    title: 'Frequently Asked Questions | BrainyGrasp',
    description:
      'Find answers to common questions about BrainyGrasp toys, safety, shipping, returns, and orders.',
    ogType: 'website',
    changefreq: 'monthly',
    priority: 0.6,
  },
  '/contact': {
    path: '/contact',
    title: 'Contact Us | BrainyGrasp',
    description:
      'Get in touch with the BrainyGrasp support team via WhatsApp, email, or our contact form.',
    ogType: 'website',
    changefreq: 'monthly',
    priority: 0.6,
  },
  '/shipping-policy': {
    path: '/shipping-policy',
    title: 'Shipping Policy | BrainyGrasp',
    description: 'Delivery timelines, shipping charges, and order tracking details for BrainyGrasp orders.',
    ogType: 'website',
    changefreq: 'yearly',
    priority: 0.4,
  },
  '/refund-policy': {
    path: '/refund-policy',
    title: 'Refund & Replacement Policy | BrainyGrasp',
    description: 'Understand BrainyGrasp eligibility, timelines, and process for refunds and replacements.',
    ogType: 'website',
    changefreq: 'yearly',
    priority: 0.4,
  },
  '/privacy-policy': {
    path: '/privacy-policy',
    title: 'Privacy Policy | BrainyGrasp',
    description: 'How BrainyGrasp collects, protects, and uses your personal information.',
    ogType: 'website',
    changefreq: 'yearly',
    priority: 0.4,
  },
  '/terms': {
    path: '/terms',
    title: 'Terms & Conditions | BrainyGrasp',
    description: 'Terms and conditions governing use of the BrainyGrasp website and purchases.',
    ogType: 'website',
    changefreq: 'yearly',
    priority: 0.4,
  },
  '/cart': {
    path: '/cart',
    title: 'Your Cart | BrainyGrasp',
    description: 'Review your selected educational toys and proceed to secure checkout.',
    noIndex: true,
  },
  '/checkout': {
    path: '/checkout',
    title: 'Secure Checkout | BrainyGrasp',
    description: 'Complete your BrainyGrasp order safely.',
    noIndex: true,
  },
  '/dashboard': {
    path: '/dashboard',
    title: 'My Account | BrainyGrasp',
    description: 'View orders, track shipments, and manage your BrainyGrasp profile.',
    noIndex: true,
  },
  '/login': {
    path: '/login',
    title: 'Sign In | BrainyGrasp',
    description: 'Sign in to your BrainyGrasp account.',
    noIndex: true,
  },
  '/profile-setup': {
    path: '/profile-setup',
    title: 'Complete Your Profile | BrainyGrasp',
    description: 'Finish setting up your BrainyGrasp account profile.',
    noIndex: true,
  },
  '/search-results': {
    path: '/search-results',
    title: 'Search Results | BrainyGrasp',
    description: 'Search BrainyGrasp educational toys, games, and gifts.',
    noIndex: true,
  },
};

export function getCanonicalUrl(pagePath: string): string {
  const normalized = pagePath.startsWith('/') ? pagePath : `/${pagePath}`;
  return `${SITE_URL}${normalized === '/' ? '/' : normalized.replace(/\.html$/, '')}`;
}

export function buildOrganizationJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: SITE_URL,
    logo: BRAND_LOGO_URL,
    contactPoint: {
      '@type': 'ContactPoint',
      telephone: '+91-9677406373',
      contactType: 'customer service',
      areaServed: 'IN',
      availableLanguage: ['English'],
    },
  };
}

export function buildWebSiteJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: SITE_URL,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${SITE_URL}/search-results?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };
}
