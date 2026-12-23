// Suggested wording for each update, and which words fill {{1}}, {{2}}…
// The client creates the template from this text and Meta approves it.

import type { MessageStage } from './types'

export const STARTERS: Record<MessageStage | 'cart', { body: string; variables: string[]; category: 'UTILITY' | 'MARKETING' }> = {
  placed: {
    category: 'UTILITY',
    body: 'Hi {{1}}, thank you for your order #{{2}}. The total is {{3}}. We will message you here when it is on its way.',
    variables: ['{{first_name}}', '{{order}}', '{{total}}'],
  },
  shipped: {
    category: 'UTILITY',
    body: 'Hi {{1}}, your order #{{2}} has been shipped. Tracking details: {{3}}. Reply here if you need any help.',
    variables: ['{{first_name}}', '{{order}}', '{{tracking}}'],
  },
  completed: {
    category: 'UTILITY',
    body: 'Hi {{1}}, your order #{{2}} is complete. Reply here if anything is not right and we will fix it.',
    variables: ['{{first_name}}', '{{order}}'],
  },
  cancelled: {
    category: 'UTILITY',
    body: 'Hi {{1}}, your order #{{2}} has been cancelled. Reply here if you did not ask for this.',
    variables: ['{{first_name}}', '{{order}}'],
  },
  refunded: {
    category: 'UTILITY',
    body: 'Hi {{1}}, your refund for order #{{2}} has been made. It can take a few days to reach your account.',
    variables: ['{{first_name}}', '{{order}}'],
  },
  cart: {
    category: 'MARKETING',
    body: 'Hi {{1}}, you left something behind: {{2}}. You can finish your order here: {{3}} and reply to us with any question.',
    variables: ['{{first_name}}', '{{items}}', '{{link}}'],
  },
}
