import {defineType, defineArrayMember} from 'sanity'
import {ImageIcon} from '@sanity/icons'

/**
 * This is the schema type for block content used in the post document type
 * Importing this type into the studio configuration's `schema` property
 * lets you reuse it in other document types with:
 *  {
 *    name: 'someName',
 *    title: 'Some title',
 *    type: 'blockContent'
 *  }
 */

export const blockContentType = defineType({
  title: 'Block Content',
  name: 'blockContent',
  type: 'array',
  of: [
    defineArrayMember({
      type: 'block',
      // Styles let you define what blocks can be marked up as. The default
      // set corresponds with HTML tags, but you can set any title or value
      // you want, and decide how you want to deal with it where you want to
      // use your content.
      styles: [
        {title: 'Normal', value: 'normal'},
        {title: 'H1', value: 'h1'},
        {title: 'H2', value: 'h2'},
        {title: 'H3', value: 'h3'},
        {title: 'H4', value: 'h4'},
        {title: 'Quote', value: 'blockquote'},
      ],
      lists: [{title: 'Bullet', value: 'bullet'}],
      // Marks let you mark up inline text in the Portable Text Editor
      marks: {
        // Decorators usually describe a single property – e.g. a typographic
        // preference or highlighting
        decorators: [
          {title: 'Strong', value: 'strong'},
          {title: 'Emphasis', value: 'em'},
        ],
        // Annotations can be any object structure – e.g. a link or a footnote.
        annotations: [
          {
            title: 'URL',
            name: 'link',
            type: 'object',
            fields: [
              {
                title: 'URL',
                name: 'href',
                type: 'url',
              },
            ],
          },
          // Internal site link — nudges authors to cross-link posts to the
          // money pages (calculators, budgeting methods, comparisons) with a
          // validated site-relative path instead of a hand-typed full URL.
          // Rendered as a Next <Link> in app/(main)/blog/[slug]/page.tsx.
          {
            title: 'Site page',
            name: 'internalLink',
            type: 'object',
            fields: [
              {
                title: 'Path (e.g. /tools/50-30-20-calculator)',
                name: 'path',
                type: 'string',
                description:
                  'Site-relative path starting with "/". Common targets: ' +
                  '/tools/budget-method-quiz, /tools/50-30-20-calculator, ' +
                  '/budgeting-methods/…, /resources/…, /compare/…, /pricing.',
                validation: (rule) =>
                  rule
                    .required()
                    .regex(/^\/[^\s]*$/, {name: 'site-relative path (must start with /)'}),
              },
            ],
          },
        ],
      },
    }),
    // You can add additional types here. Note that you can't use
    // primitive types such as 'string' and 'number' in the same array
    // as a block type.
    defineArrayMember({
      type: 'image',
      icon: ImageIcon,
      options: {hotspot: true},
      fields: [
        {
          name: 'alt',
          type: 'string',
          title: 'Alternative Text',
        }
      ]
    }),
    defineArrayMember({type: 'table'}),
  ],
})
