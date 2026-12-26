# Set up your company, products and repositories

One company, any number of products, and which repository belongs to which, set up on your computer step by step.

This is for the owner, on their own computer. It records your company once, then the products it has and the repositories
that belong to each. It is tested against a stand-in for GitHub, not yet against every kind of real organization.

## The idea

- A **company** is your GitHub organization or account, such as `acme`.
- A **product** is something the company makes. A company can have many, and a product can have several repositories.
- The **company repository**, named `<company>-os` such as `acme-os`, is private and holds plans, decisions and people. It
  has one folder for each product. Your code stays in its own repositories.

You run setup inside a product's repository, but the company is not named after the product. onecrew reads the company
from the repository's GitHub owner and asks you to confirm.

## Step 1: Sign in to GitHub

```
gh auth login
gh auth status
```

`gh auth status` names your account. If you will invite people from onecrew, allow it as well:

```
gh auth refresh -h github.com -s admin:org
```

## Step 2: Run the setup in one product's repository

```
cd path/to/your/product
onecrew setup --all
```

| It asks | Answer |
| --- | --- |
| the company | press Enter if the name it found is right, or type yours |
| the product | press Enter if this repository is that product, or type the product's name |
| other repositories beside this one | Enter for all of them, `none`, or numbers such as `1,3` for the ones that are your products |
| the company repository | use the one it found, create `<company>-os`, or leave it for later |

If you already keep company files in a repository with another name, setup offers to keep the name or to rename it. A rename
is never the default, and it shows what would change first.

Nothing is written until you say yes at the end.

## Step 3: Set up the company's records

```
onecrew company setup
```

It goes through seven parts. Each is saved when it is done, so you can type `quit` and carry on another day.

| Part | What it does | You can skip it |
| --- | --- | --- |
| You, the company owner | records you as the first person, from your GitHub sign-in | no, the rest acts as you |
| Your GitHub organization | reads its teams, members and repositories; GitHub is not changed | yes |
| Departments, products and projects | suggests a product for each code repository; you confirm or change it | yes |
| Company knowledge repositories | which repositories hold documents rather than code | yes |
| Signing in | whether everyone must prove who they are with GitHub | yes |
| Company Google Drive | makes the company's folders in it: [Connect Google Drive](google-drive.md) first | yes |
| Where company records live | just you, or a team | yes |

All of it is saved in the company repository when you have one: people, departments, the storage plan, the Drive and Slack
connections, objectives and the budget. Every product of the company reads the same records, and people who can only read a
product do not see them. Commit and push the company repository to share a change.

### If the records are in a product

Records made before the company had a repository are still in the product where they were made. onecrew keeps using them
there until you move them.

```
onecrew company records              where they are, and which are still in this product
onecrew company records move --yes   move them to the company repository
```

In the browser, **Settings** and **Setup** show the same list with a **Move to the company repository** button. If the
company repository already has another version of a record, nothing moves until you keep one of the two. Nothing is
committed: look at the change in both repositories, then commit it. The product's git history still holds the old copy.

## Step 4: Check it

```
onecrew company people whoami
onecrew company scope list
```

The first names you as the company owner. The second prints the company with its departments, products and projects.

## Add a product later

```
onecrew company scope add product billing --name "Billing" --in <department>
onecrew company scope add project billing-api --in billing
onecrew company scope repo billing-api acme/billing-api
onecrew company scope list
```

Use a department from `scope list`. A product sits in a department, a project sits in a product, and a repository belongs to
a project.

## Add several repositories at once

```
onecrew company repos discover --org acme
onecrew company scope import
onecrew company scope import --apply
```

`discover` lists the organization's repositories. `import` shows where each would go and `--apply` saves it. It asks only about
the ones it cannot place.

## Run it again

You can run `onecrew setup` and `onecrew company setup` again at any time, in the terminal or on the **Setup** page of the web
app. What is already set stays as it is unless you choose something else.

## If something goes wrong

| You see | Do this |
| --- | --- |
| it says GitHub is not signed in | run `gh auth login`, then the setup again |
| the wrong company name | type the right one when it asks; it is read from the repository's `origin` address |
| a repository is under the wrong product | `onecrew company scope answer <owner/name> <product> --as me`, then `scope import --apply` |
| `import` finds no teams | your account may not see the organization's teams; ask an owner of the organization |

## Next

[Run a company server](company-server.md) so your team has one address, or read
[Run the company in onecrew](company-os.md) for each command in detail.
