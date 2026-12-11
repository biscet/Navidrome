import React from 'react'
import { Route } from 'react-router-dom'
import Search from './studio/Search'
import Home from './studio/Home'
import Personal from './personal/Personal'
import Discover from './discovery/Discover'

const routes = [
  <Route exact path="/listen" component={Home} key="listen" />,
  <Route exact path="/search" component={Search} key="search" />,
  <Route exact path="/discover" component={Discover} key="discover" />,
  <Route exact path="/personal" render={() => <Personal />} key={'personal'} />,
]

export default routes
